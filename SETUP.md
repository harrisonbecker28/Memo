# One-time setup (for Claude Code on Georgi's computer)

Goal: Memo goes live at https://memo-de25f.web.app with Google sign-in, saving and Stripe test payments, and every push to `main` updates the website automatically.

Rules while doing this:
- Never ask Georgi to paste a Stripe secret key (`sk_...`) or webhook secret (`whsec_...`) into the chat. When a command needs one, ask him to run that command himself with `!` in front, so he types it into the hidden terminal prompt.
- Explain each step in one plain sentence before running it. Georgi has no coding background.

## 0. Tools
1. Check `node -v` is 20 or newer and `git --version` works. Install what's missing (nodejs.org LTS, git-scm.com).
2. `npm install` in the repo root and in `functions/`.
3. `npm run build` (bundles `src/cloud.js` into `public/cloud.js`).

## 1. Firebase sign-in
`npx firebase-tools@latest login` (opens the browser; Georgi signs in with the Google account that owns project `memo-de25f`).
Check `npx firebase-tools projects:list` shows `memo-de25f`. The project must be on the **Blaze** plan.

## 2. Firebase console checks (Georgi does these in the browser)
- Authentication → Sign-in method → **Google** enabled.
- Firestore Database exists (location europe-west / eur3, production mode).

## 3. Stripe webhook (Georgi, in the Stripe Dashboard, test mode / sandbox)
Developers → Webhooks → Add destination/endpoint:
- URL: `https://memo-de25f.web.app/api/stripe-webhook`
- Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `charge.refunded`
Then he reveals the endpoint's signing secret (`whsec_...`) for the next step.

## 4. Secrets (Georgi runs these himself)
```
! npx firebase-tools functions:secrets:set STRIPE_SECRET_KEY --project memo-de25f
! npx firebase-tools functions:secrets:set STRIPE_WEBHOOK_SECRET --project memo-de25f
```
First value: Stripe test-mode secret key (Developers → API keys). Second: the `whsec_...` from step 3.

## 5. First deploy
`npx firebase-tools deploy --project memo-de25f` (website, Firestore rules, functions). Accept enabling the Google Cloud APIs it asks for. Functions deploy can take several minutes the first time.
Then open https://memo-de25f.web.app and check: the app loads, "Sign In with Google" works, the Pro screen opens Stripe checkout.

## 6. Automatic website updates
`npx firebase-tools init hosting:github`:
- repository: `harrisonbecker28/Memo`
- run a build script before every deploy: yes → `npm ci && npm run build`
- deploy on merge to the live channel: yes, branch `main`
- preview channels for pull requests: no
- if it asks to overwrite `firebase.json` or `public/index.html`: **no**
Commit and push the workflow file it creates.
After this, every push to `main` updates the website. Functions and Firestore rules only change with `npx firebase-tools deploy --only functions,firestore:rules --project memo-de25f` from this computer.

## 7. Test purchases
Card `4242 4242 4242 4242`, any future date, any CVC. Buy monthly, yearly and Lifetime with different Google accounts and check Pro switches on within seconds (Firestore `billing/{uid}`), then cancel/refund and check it switches off.
Function logs: `npx firebase-tools functions:log --project memo-de25f`.
