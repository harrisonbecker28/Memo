// Memo's server: sells Memo Pro through Stripe (Managed Payments) and keeps
// each player's Pro status in Firestore at billing/{uid}.
// Only these functions write billing/{uid}; the app can read its own doc.

const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret, defineString } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const Stripe = require("stripe");
const { planFromPrice, proFromSubscription } = require("./pro");

initializeApp();
const db = getFirestore();

// Secrets live in Firebase's secret storage, never in this file.
const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
const STRIPE_WEBHOOK_SECRET = defineSecret("STRIPE_WEBHOOK_SECRET");
// The website address players return to after paying.
const SITE_URL = defineString("SITE_URL", { default: "https://memo.web.app" });

// Memo Pro prices (Stripe test mode). Which one is monthly, yearly or
// lifetime is read from Stripe, so the order here doesn't matter.
const PRICE_IDS = [
  "price_1UiU1tGTClOi9Ad2KFphchwe",
  "price_1UiUluGTClOi9Ad2f8kw6apF",
  "price_1UiUlPGTClOi9Ad2cwI2669C",
];
const TRIAL_DAYS = 3;
const REGION = "europe-west1";

let client;
function stripe() {
  if (!client) client = new Stripe(STRIPE_SECRET_KEY.value());
  return client;
}

// plan name -> price id, looked up once per server instance.
let planCache = null;
async function plans() {
  if (planCache) return planCache;
  const out = {};
  for (const id of PRICE_IDS) {
    const price = await stripe().prices.retrieve(id);
    const plan = planFromPrice(price);
    if (!plan) {
      logger.warn(`Price ${id} isn't monthly, yearly or one-time; skipped.`);
      continue;
    }
    if (price.tax_behavior !== "inclusive") {
      logger.warn(`Price ${id} (${plan}) adds VAT on top of the price. Turn on "Include tax in prices".`);
    }
    out[plan] = id;
  }
  planCache = out;
  return out;
}

async function planForPriceId(priceId) {
  const all = await plans();
  return Object.keys(all).find((k) => all[k] === priceId) || null;
}

const billingRef = (uid) => db.doc(`billing/${uid}`);

async function uidForCustomer(customerId) {
  if (!customerId) return null;
  const q = await db.collection("billing").where("stripeCustomer", "==", customerId).limit(1).get();
  return q.empty ? null : q.docs[0].id;
}

// ---- 1. Start checkout -------------------------------------------------
// Called by the app with { plan: "monthly" | "yearly" | "lifetime" }.
// Returns { url } of Stripe's payment page.
exports.startCheckout = onCall(
  { region: REGION, secrets: [STRIPE_SECRET_KEY] },
  async (req) => {
    const uid = req.auth && req.auth.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");
    const plan = req.data && req.data.plan;
    const priceId = (await plans())[plan];
    if (!priceId) throw new HttpsError("invalid-argument", "Unknown plan.");

    const snap = await billingRef(uid).get();
    const pro = snap.get("pro") || {};
    if (pro.active && pro.plan === "lifetime") {
      throw new HttpsError("already-exists", "You already have Memo Pro for life.");
    }
    if (pro.active && plan !== "lifetime") {
      throw new HttpsError("already-exists", "You already have Memo Pro.");
    }

    const site = SITE_URL.value().replace(/\/$/, "");
    const params = {
      mode: plan === "lifetime" ? "payment" : "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      managed_payments: { enabled: true },
      client_reference_id: uid,
      metadata: { uid, plan },
      success_url: `${site}/?checkout=done`,
      cancel_url: `${site}/?checkout=cancel`,
    };
    const customer = snap.get("stripeCustomer");
    if (customer) params.customer = customer;
    else if (req.auth.token.email) params.customer_email = req.auth.token.email;

    if (plan === "lifetime") {
      if (!customer) params.customer_creation = "always";
      params.payment_intent_data = { metadata: { uid, plan } };
    } else {
      params.subscription_data = { metadata: { uid, plan } };
      // One free trial per account.
      if (!snap.get("hadTrial")) params.subscription_data.trial_period_days = TRIAL_DAYS;
    }

    const session = await stripe().checkout.sessions.create(params);
    return { url: session.url };
  }
);

// ---- 2. Manage subscription -------------------------------------------
// Returns { url } of a page where the player can cancel or change plans.
exports.manageSubscription = onCall(
  { region: REGION, secrets: [STRIPE_SECRET_KEY] },
  async (req) => {
    const uid = req.auth && req.auth.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");
    const customer = (await billingRef(uid).get()).get("stripeCustomer");
    if (!customer) throw new HttpsError("not-found", "No purchases yet.");
    try {
      const s = await stripe().billingPortal.sessions.create({
        customer,
        return_url: SITE_URL.value(),
      });
      return { url: s.url };
    } catch (e) {
      // Managed Payments subscriptions are also managed on Link's website.
      logger.warn("Customer portal unavailable, sending to Link", e.message);
      return { url: "https://link.com" };
    }
  }
);

// ---- 3. Stripe webhook ------------------------------------------------
// Stripe calls this after purchases, renewals, cancellations and refunds.
// It is the only place Pro is switched on or off.
exports.stripeWebhook = onRequest(
  { region: REGION, secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET] },
  async (req, res) => {
    let event;
    try {
      event = stripe().webhooks.constructEvent(
        req.rawBody,
        req.headers["stripe-signature"],
        STRIPE_WEBHOOK_SECRET.value()
      );
    } catch (e) {
      logger.warn("Webhook signature check failed", e.message);
      res.status(400).send("Bad signature");
      return;
    }

    try {
      const obj = event.data.object;
      switch (event.type) {
        case "checkout.session.completed":
        case "checkout.session.async_payment_succeeded":
          await onCheckout(obj);
          break;
        case "customer.subscription.created":
        case "customer.subscription.updated":
        case "customer.subscription.deleted":
        case "customer.subscription.paused":
        case "customer.subscription.resumed":
          await onSubscription(obj.id);
          break;
        case "charge.refunded":
          await onRefund(obj);
          break;
        default:
          break;
      }
      res.json({ received: true });
    } catch (e) {
      // A 500 makes Stripe retry later.
      logger.error(`Webhook ${event.type} failed`, e);
      res.status(500).send("Error");
    }
  }
);

async function onCheckout(session) {
  const uid = session.client_reference_id || (session.metadata && session.metadata.uid);
  if (!uid) {
    logger.warn(`Checkout ${session.id} has no player id`);
    return;
  }
  const customer = typeof session.customer === "string" ? session.customer : session.customer && session.customer.id;
  if (customer) {
    await billingRef(uid).set({ stripeCustomer: customer, updated: FieldValue.serverTimestamp() }, { merge: true });
  }

  if (session.mode === "subscription" && session.subscription) {
    const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
    await onSubscription(subId, uid);
    return;
  }

  if (session.mode === "payment" && session.payment_status === "paid") {
    const ref = billingRef(uid);
    const old = (await ref.get()).get("pro") || {};
    // Upgrading to Lifetime: stop the old subscription so it isn't billed again.
    if (old.sub && old.plan !== "lifetime" && old.active) {
      try {
        await stripe().subscriptions.cancel(old.sub);
      } catch (e) {
        logger.error(`Couldn't cancel ${old.sub} after Lifetime purchase`, e.message);
      }
    }
    const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent && session.payment_intent.id;
    await ref.set(
      {
        pro: { active: true, plan: "lifetime", status: "paid", payment: pi || null, since: Date.now() },
        updated: FieldValue.serverTimestamp(),
      },
      { mergeFields: ["pro", "updated"] }
    );
    logger.info(`Lifetime Pro on for ${uid}`);
  }
}

// Always re-reads the subscription, so events arriving out of order can't
// leave a stale status behind.
async function onSubscription(subId, knownUid) {
  const sub = await stripe().subscriptions.retrieve(subId);
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const uid = knownUid || (sub.metadata && sub.metadata.uid) || (await uidForCustomer(customer));
  if (!uid) {
    logger.warn(`Subscription ${subId} has no player id`);
    return;
  }
  const item = sub.items.data[0];
  const plan = (await planForPriceId(item && item.price && item.price.id)) || planFromPrice(item && item.price);
  const next = proFromSubscription(sub, plan);

  const ref = billingRef(uid);
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() || {};
    const update = { stripeCustomer: customer, updated: FieldValue.serverTimestamp() };
    if (sub.trial_end) update.hadTrial = true;
    const curPro = cur.pro || {};
    const lifetime = curPro.active && curPro.plan === "lifetime";
    // Lifetime always wins; otherwise ignore events about an older
    // subscription once a newer one is on record.
    const otherSub = curPro.sub && curPro.sub !== sub.id && curPro.active && !next.active;
    if (!lifetime && !otherSub) update.pro = next;
    // mergeFields replaces `pro` whole, so no old fields linger in it.
    tx.set(ref, update, { mergeFields: Object.keys(update) });
  });
  logger.info(`Subscription ${sub.id} for ${uid}: ${sub.status}`);
}

// A full refund of the Lifetime payment removes Pro.
async function onRefund(charge) {
  if (!charge.refunded) return;
  const customer = typeof charge.customer === "string" ? charge.customer : charge.customer && charge.customer.id;
  const uid = await uidForCustomer(customer);
  if (!uid) return;
  const ref = billingRef(uid);
  const pro = (await ref.get()).get("pro") || {};
  const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent && charge.payment_intent.id;
  if (pro.plan === "lifetime" && pro.payment && pro.payment === pi) {
    await ref.set(
      { pro: { ...pro, active: false, status: "refunded" }, updated: FieldValue.serverTimestamp() },
      { mergeFields: ["pro", "updated"] }
    );
    logger.info(`Lifetime Pro removed for ${uid} after refund`);
  }
}
