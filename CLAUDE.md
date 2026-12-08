# Memo

Memory-training web app by Georgi (no coding background: explain in plain words, act rather than ask).

- `public/index.html` is the whole app (one file, English + Bulgarian). Bulgarian strings are keyed by the English text in the `/*BG-DICT*/` block; add a Bulgarian line for every new English string.
- `src/cloud.js` → `npm run build` → `public/cloud.js`: Firebase sign-in, Firestore, Pro status, checkout.
- `functions/`: Stripe checkout, subscription page and webhook (Managed Payments). Only these write `billing/{uid}`.
- `firestore.rules`: who can read and write what.
- Firebase project `memo-de25f`, site https://memo-de25f.web.app.
- Never ask for Stripe secret keys or webhook secrets in chat; they live in Firebase secrets.
- First-time setup steps: `SETUP.md`.
