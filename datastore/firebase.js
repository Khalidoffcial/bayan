// Import the functions you need from the SDKs you need
const { initializeApp } = require("firebase/app");
const { getStorage } = require("firebase/storage");
const { getDatabase, ref, set, get, update, remove, child, push, query, equalTo, orderByChild, runTransaction, onValue } = require('firebase/database');

// SINGLE SOURCE OF TRUTH for the Firebase project used by the USER/AUTH
// database (chatweb-2e06a). The client-SDK config literal stays here because
// admin/firebaseIdToken.js and the frontend derive the project id from it.
const firebaseConfig = {
    apiKey: "AIzaSyBWMBlurKyunm81JkOKNLFcQxAWtqXJWkg",
    authDomain: "chatweb-2e06a.firebaseapp.com",
    databaseURL: "https://chatweb-2e06a-default-rtdb.firebaseio.com",
    projectId: "chatweb-2e06a",
    storageBucket: "chatweb-2e06a.firebasestorage.app",
    messagingSenderId: "166944814017",
    appId: "1:166944814017:web:276cc29b64c7c68b4a3540",
    measurementId: "G-PLBHJ8PNR5"
};

const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
const FIREBASE_DATABASE_URL = firebaseConfig.databaseURL;

// ── SECURITY FIX (Permission Denied root cause) ─────────────────────────────
// The server previously performed user/auth database operations with the
// UNAUTHENTICATED client SDK. Realtime Database rules correctly require an
// authenticated identity, so every backend read/write of user_data/Profile,
// username_index, control_moderation/*, etc. failed with PERMISSION_DENIED.
//
// Fix: when server credentials are present, route the user DB through the
// Firebase ADMIN SDK database channel. The Admin SDK is a trusted backend
// identity — it bypasses rules WITHOUT relaxing them (rules stay locked to
// authenticated end users; nothing is made public). No paths, record shapes
// or call sites change: every consumer keeps calling ref(db, path), get(),
// set(), update(), query(orderByChild(...), equalTo(...)) etc.
//
// Credential sources (first match wins):
//   1. FIREBASE_SERVICE_ACCOUNT_JSON  — full service-account JSON (Railway var)
//   2. GOOGLE_APPLICATION_CREDENTIALS — path to a service-account file
//
// When neither is available (local dev / unit tests) we fall back to the
// original client SDK exactly as before — behavior is unchanged.
const contentApp = initializeApp(firebaseConfig, "contentApp");
const storage = getStorage(contentApp);

function buildAdminDatabase() {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
        return null;
    }
    try {
        const admin = require("firebase-admin");
        const credential = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
            ? admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON))
            : admin.credential.applicationDefault();
        const adminApp = admin.initializeApp(
            {
                credential,
                databaseURL: process.env.FIREBASE_DATABASE_URL || FIREBASE_DATABASE_URL,
                projectId: FIREBASE_PROJECT_ID,
            },
            "bayan-admin-db"
        );
        console.log("[firebase] user DB via ADMIN SDK (rules bypassed as trusted backend)");
        return admin.database(adminApp);
    } catch (err) {
        // A malformed credential must NOT take the server down; the client-SDK
        // fallback preserves the previous (degraded) behavior and auth routes
        // already map access failures to clean 503s.
        console.error("[firebase] ADMIN SDK init failed, falling back to client SDK:", err.message);
        return null;
    }
}

const adminRdb = buildAdminDatabase();

if (adminRdb) {
    // ── Admin-backed API (same surface as the client SDK exports) ───────────
    const refA = (dbArg, path) => adminRdb.ref(String(path));
    const setA = (r, value) => r.set(value === undefined ? null : value);
    const getA = (r) => r.get();
    const updateA = (r, patch) => r.update(patch === undefined ? null : patch);
    const removeA = (r) => r.remove();
    const childA = (r, sub) => r.child(String(sub));
    // push() with no value must return a Reference with a key (callers do
    // `const r = push(...); set(r, value)`).
    const pushA = (r, value) => (value === undefined ? r.push() : r.push(value));
    const onValueA = (r, cb) => r.on("value", cb);
    // Query builder descriptors — the client SDK's query(ref, orderByChild(x),
    // equalTo(y)) shape is preserved by folding tagged operators onto the
    // admin Query object.
    const orderByChildA = (c) => ({ __op: "orderByChild", c });
    const equalToA = (v) => ({ __op: "equalTo", v });
    const limitToLastA = (n) => ({ __op: "limitToLast", n });
    const limitToFirstA = (n) => ({ __op: "limitToFirst", n });
    const queryA = (r, ...ops) =>
        ops.reduce((q, o) => {
            if (!o || !o.__op) return q;
            if (o.__op === "orderByChild") return q.orderByChild(o.c);
            if (o.__op === "equalTo") return q.equalTo(o.v);
            if (o.__op === "limitToLast") return q.limitToLast(o.n);
            if (o.__op === "limitToFirst") return q.limitToFirst(o.n);
            return q;
        }, r);
    const runTransactionA = (r, fn) => r.transaction(fn);

    module.exports = {
        db: adminRdb,
        storage,
        FIREBASE_PROJECT_ID,
        FIREBASE_DATABASE_URL,
        ADMIN_DB_ACTIVE: true,
        ref: refA,
        set: setA,
        get: getA,
        update: updateA,
        remove: removeA,
        child: childA,
        push: pushA,
        query: queryA,
        equalTo: equalToA,
        orderByChild: orderByChildA,
        limitToLast: limitToLastA,
        limitToFirst: limitToFirstA,
        runTransaction: runTransactionA,
        onValue: onValueA,
    };
} else {
    const db = getDatabase(contentApp);
    module.exports = {
        db,
        storage,
        FIREBASE_PROJECT_ID,
        FIREBASE_DATABASE_URL,
        ADMIN_DB_ACTIVE: false,
        ref, set, get, update, remove, child, push, query, equalTo, orderByChild,
        runTransaction,
        limitToLast: (n) => ({ __op: "limitToLast", n }),
        limitToFirst: (n) => ({ __op: "limitToFirst", n }),
        onValue,
    };
}
