// Pure helpers: turn Stripe objects into Memo's plan names and Pro status.
// No network or database here, so they can be tested on their own.

// Which Memo plan a Stripe price is, read from the price itself.
function planFromPrice(price) {
  if (!price || price.active === false) return null;
  if (price.type === "one_time") return "lifetime";
  const every = price.recurring && price.recurring.interval;
  const count = (price.recurring && price.recurring.interval_count) || 1;
  if (every === "month" && count === 1) return "monthly";
  if (every === "year" && count === 1) return "yearly";
  return null;
}

// Statuses that keep Pro switched on. past_due keeps it on while Stripe
// retries the card; Stripe moves it to unpaid or canceled if retries fail.
const ACTIVE = new Set(["active", "trialing", "past_due"]);

// Pro fields for a subscription. `plan` comes from the price on it.
function proFromSubscription(sub, plan) {
  const item = sub.items && sub.items.data && sub.items.data[0];
  const periodEnd = item && item.current_period_end;
  return {
    active: ACTIVE.has(sub.status),
    plan: plan || null,
    status: sub.status,
    sub: sub.id,
    trialEnd: sub.trial_end ? sub.trial_end * 1000 : null,
    until: periodEnd ? periodEnd * 1000 : null,
    cancelAtPeriodEnd: !!sub.cancel_at_period_end || !!sub.cancel_at,
  };
}

module.exports = { planFromPrice, proFromSubscription, ACTIVE };
