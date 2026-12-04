// Memo's link to Firebase: Google sign-in, saving progress, the leaderboard,
// Pro status and checkout. The app talks to it through window.MemoCloud,
// plus a small window.claude stand-in so the existing saving code works unchanged.
import { initializeApp } from "firebase/app";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider,
  signInWithPopup, signInWithRedirect, getRedirectResult, signOut,
} from "firebase/auth";
import {
  initializeFirestore, doc, collection, getDoc, setDoc, deleteDoc,
  onSnapshot, query, limit,
} from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";

const REGION = "europe-west1";
const PLAN = { month: "monthly", year: "yearly", life: "lifetime" };
const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

const Cloud = {
  on: false,        // Firebase is configured on this site
  ready: false,     // first sign-in check finished
  user: null,       // { uid, name, email, photo } or null
  pro: null,        // billing/{uid}.pro, or null
  billingKnown: false,
  hadTrial: false,  // a free trial was already used on this account
  signIn, signOut: out, checkout, manage,
  isPro: () => !!(Cloud.pro && Cloud.pro.active),
};
window.MemoCloud = Cloud;

const cfg = window.MEMO_FB;
let auth, fs, fns, billingStop = null;

if (cfg && cfg.apiKey && cfg.projectId) {
  // On the live site, sign-in runs through the site's own address, which
  // keeps Google sign-in working in phone browsers that block third-party storage.
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const app = initializeApp({ ...cfg, authDomain: local ? cfg.authDomain : location.hostname });
  auth = getAuth(app);
  fs = initializeFirestore(app, { ignoreUndefinedProperties: true });
  fns = getFunctions(app, REGION);
  Cloud.on = true;

  getRedirectResult(auth).catch((e) => emit("memo-auth-error", { code: e && e.code }));

  onAuthStateChanged(auth, (u) => {
    const was = Cloud.user && Cloud.user.uid;
    Cloud.user = u ? { uid: u.uid, name: u.displayName || "", email: u.email || "", photo: u.photoURL || "" } : null;
    Cloud.ready = true;
    if (billingStop) { billingStop(); billingStop = null; }
    Cloud.pro = null; Cloud.billingKnown = false; Cloud.hadTrial = false;
    if (u) {
      installShim(u);
      billingStop = onSnapshot(
        doc(fs, "billing", u.uid),
        (s) => {
          const d = (s.exists() && s.data()) || {};
          Cloud.pro = d.pro || null; Cloud.hadTrial = !!d.hadTrial; Cloud.billingKnown = true;
          emit("memo-pro", Cloud.pro);
        },
        () => { Cloud.billingKnown = true; emit("memo-pro", Cloud.pro); }
      );
    }
    emit("memo-auth", { user: Cloud.user, changed: (was || null) !== (u ? u.uid : null) });
  });
} else {
  Cloud.ready = true;
}

async function signIn() {
  if (!auth) throw Object.assign(new Error("not configured"), { code: "memo/off" });
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    const code = e && e.code;
    if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment" || code === "auth/cancelled-popup-request") {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw e;
  }
}

async function out() {
  if (auth) await signOut(auth);
}

// Opens Stripe's payment page for "month", "year" or "life".
async function checkout(plan) {
  if (!fns) throw Object.assign(new Error("not configured"), { code: "memo/off" });
  const r = await httpsCallable(fns, "startCheckout")({ plan: PLAN[plan] || plan });
  location.href = r.data.url;
}

// Opens the page where a subscription can be cancelled or changed.
async function manage() {
  const r = await httpsCallable(fns, "manageSubscription")({});
  location.href = r.data.url;
}

// ---- window.claude stand-in -------------------------------------------
// Memo was first built as a Claude artifact that saves through
// window.claude.use('db'). These wrappers give it the same shape on Firebase.
// Personal progress (data/users/...) is stored as one JSON string per doc,
// which Firestore stores as-is whatever shape the app's data has.
const wrapSnap = (s, decode) => ({
  exists: s.exists(),
  id: s.id,
  data: () => {
    const d = s.data();
    if (!d) return d;
    if (decode && typeof d.j === "string") { try { return JSON.parse(d.j); } catch (e) { return {}; } }
    return d;
  },
});
const isPersonal = (path) => /^data\/users\//.test(path);

function docW(path) {
  const ref = doc(fs, path), enc = isPersonal(path);
  return {
    id: ref.id,
    get: async () => wrapSnap(await getDoc(ref), enc),
    set: (v) => setDoc(ref, enc ? { j: JSON.stringify(v), t: Date.now() } : v),
    delete: () => deleteDoc(ref),
    onSnapshot: (cb, err) => onSnapshot(ref, (s) => cb(wrapSnap(s, enc)), err),
  };
}
function colW(path, n) {
  return {
    doc: (id) => docW(path + "/" + id),
    limit: (k) => colW(path, k),
    onSnapshot: (cb, err) => {
      const c = collection(fs, path);
      return onSnapshot(n ? query(c, limit(n)) : c, (qs) => cb({
        size: qs.size,
        metadata: qs.metadata,
        docs: qs.docs.map((d) => ({ id: d.id, exists: true, data: () => d.data() })),
      }), err);
    },
  };
}
const dbW = { collection: (p) => colW(p), doc: (p) => docW(p) };

function installShim(u) {
  const userW = {
    id: async () => u.uid,
    me: async () => ({ name: u.displayName || "", avatarUrl: u.photoURL || "" }),
    can: async () => true,
  };
  window.claude = { firebase: true, use: async (cap) => (cap === "db" ? dbW : cap === "user" ? userW : null) };
}
