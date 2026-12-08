# Memo

Memory-training web app. Hosted on Firebase; Memo Pro is sold through Stripe (Managed Payments).

- `public/` the app (`index.html`), its pictures, `firebase-config.js` (Firebase web settings, not secret) and `cloud.js` (built from `src/cloud.js` with `npm run build`)
- `functions/` server: `startCheckout`, `manageSubscription`, `stripeWebhook`
- `firestore.rules` who can read and write what

Live site: https://memo-de25f.web.app (Firebase project `memo-de25f`)

Stripe webhook address: `https://memo-de25f.web.app/api/stripe-webhook`
Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `charge.refunded`.

Secrets (set with `firebase functions:secrets:set`, never committed): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.

Free vs Pro limits apply only when `firebase-config.js` is filled in. Pro status is read from `billing/{uid}`, which only the functions write.

First-time setup: `SETUP.md`. After it, every push to `main` updates the website; functions and rules deploy with `npx firebase-tools deploy --only functions,firestore:rules`.
