/**
 * Firebase Admin SDK bootstrap — Bayan Space.
 *
 * ONE place that initializes the Firebase Admin app and hands out the
 * Realtime Database instance. Used by:
 *   - datastore/firebase.js (privileged server-side DB access to chatweb-2e06a)
 *   - admin/firebaseIdToken.js (ID-token verification)
 *
 * Compatibility:
 *   firebase-admin v14 exposes the credential helpers at the TOP LEVEL
 *   (`admin.cert`, `admin.applicationDefault`, `admin.refreshToken`) and the
 *   database/auth factories only on their subpaths
 *   (`firebase-admin/database#getDatabase`, `firebase-admin/auth#getAuth`).
 *   `admin.credential.*` and `admin.database()` no longer exist — calling them
 *   threw `Cannot read properties of undefined (reading 'applicationDefault')`
 *   and left the backend on the anonymous client SDK (PERMISSION_DENIED).
 *   We accept both shapes so a future minor-version change cannot break auth.
 *
 * Credentials (first match wins, never logged):
 *   1. FIREBASE_SERVICE_ACCOUNT_JSON — full service-account JSON (Railway var)
 *   2. GOOGLE_APPLICATION_CREDENTIALS — path to a service-account file / ADC
 *
 * Failure mode: `initAdminApp()` THROWS a sanitized error with a stable
 * `code` (FIREBASE_ADMIN_INIT_FAILED). Callers decide how to degrade:
 *   - DB layer: falls back to the client SDK and logs loudly (auth still works
 *     locally, and production surfaces the misconfiguration instead of hiding it)
 *   - token verifier: fails closed (503 GOOGLE_AUTH_UNAVAILABLE)
 */
"use strict";

const APP_NAME = "bayan-admin";

let cachedApp = null;
let initError = null;

function hasServiceAccountEnv() {
    return Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_APPLICATION_CREDENTIALS);
}

/** Normalize a parsed service account: escaped "\\n" in private_key → real newlines. */
function normalizeServiceAccount(raw) {
    const sa = { ...raw };
    if (typeof sa.private_key === "string") {
        sa.private_key = sa.private_key.includes("\\n")
            ? sa.private_key.replace(/\\n/g, "\n")
            : sa.private_key;
    }
    return sa;
}

/** True when private_key is a usable PEM (real newlines, BEGIN/END markers). */
function validatePrivateKey(privateKey) {
    if (typeof privateKey !== "string") return false;
    if (privateKey.includes("\\n")) return false;
    return /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey) && privateKey.includes("\n");
}

function parseServiceAccountJson() {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (e) {
        // Railway users frequently store the JSON base64-encoded to avoid
        // newline mangling in the UI — accept that too.
        try {
            parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
        } catch (_) {
            throw Object.assign(
                new Error("FIREBASE_ADMIN_INIT_FAILED: FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON"),
                { code: "FIREBASE_ADMIN_INIT_FAILED" }
            );
        }
    }
    if (!parsed || typeof parsed !== "object" || !parsed.project_id || !parsed.private_key || !parsed.client_email) {
        throw Object.assign(
            new Error("FIREBASE_ADMIN_INIT_FAILED: service account JSON is missing project_id/private_key/client_email"),
            { code: "FIREBASE_ADMIN_INIT_FAILED" }
        );
    }
    const normalized = normalizeServiceAccount(parsed);
    if (!validatePrivateKey(normalized.private_key)) {
        // Never echo the key — only its shape verdict.
        throw Object.assign(
            new Error("FIREBASE_ADMIN_INIT_FAILED: service-account private_key is not a valid PEM " +
                "(re-paste the JSON with real newlines, or store it base64-encoded)"),
            { code: "FIREBASE_ADMIN_INIT_FAILED" }
        );
    }
    return normalized;
}

function buildCredential(admin) {
    // v14+: top-level helpers. v9/v10: admin.credential.* — support both.
    const certFn = admin.cert || (admin.credential && admin.credential.cert);
    const adcFn = admin.applicationDefault || (admin.credential && admin.credential.applicationDefault);

    if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
        const svc = parseServiceAccountJson();
        if (typeof certFn !== "function") {
            throw Object.assign(
                new Error("FIREBASE_ADMIN_INIT_FAILED: firebase-admin exposes no cert() helper"),
                { code: "FIREBASE_ADMIN_INIT_FAILED" }
            );
        }
        return { credential: certFn.call(admin, svc), projectId: svc.project_id };
    }
    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
        if (typeof adcFn !== "function") {
            throw Object.assign(
                new Error("FIREBASE_ADMIN_INIT_FAILED: firebase-admin exposes no applicationDefault() helper"),
                { code: "FIREBASE_ADMIN_INIT_FAILED" }
            );
        }
        return { credential: adcFn.call(admin), projectId: process.env.FIREBASE_PROJECT_ID || null };
    }
    throw Object.assign(
        new Error(
            "FIREBASE_ADMIN_INIT_FAILED: no server credentials. Set FIREBASE_SERVICE_ACCOUNT_JSON " +
            "(service-account JSON for the user project) or GOOGLE_APPLICATION_CREDENTIALS."
        ),
        { code: "FIREBASE_ADMIN_INIT_FAILED" }
    );
}

/**
 * Returns the initialized admin App (cached, single instance).
 * @param {{projectId?:string, databaseURL?:string}} options
 * @throws error with code FIREBASE_ADMIN_INIT_FAILED
 */
function initAdminApp(options = {}) {
    if (cachedApp) return cachedApp;
    if (initError) throw initError;

    try {
        const admin = require("firebase-admin");
        const { credential, projectId } = buildCredential(admin);
        const app = admin.initializeApp(
            {
                credential,
                projectId: projectId || options.projectId || process.env.FIREBASE_PROJECT_ID || undefined,
                databaseURL: options.databaseURL || process.env.FIREBASE_DATABASE_URL || undefined,
            },
            APP_NAME
        );
        cachedApp = app;
        return app;
    } catch (err) {
        initError = err && err.code === "FIREBASE_ADMIN_INIT_FAILED"
            ? err
            : Object.assign(new Error("FIREBASE_ADMIN_INIT_FAILED: " + (err && err.message)), {
                code: "FIREBASE_ADMIN_INIT_FAILED",
            });
        throw initError;
    }
}

/** Realtime Database handle from the shared Admin app (null on failure). */
function getAdminDatabase(options = {}) {
    try {
        const app = initAdminApp(options);
        const { getDatabase } = require("firebase-admin/database");
        return getDatabase(app);
    } catch (err) {
        throw err;
    }
}

/** Firebase Auth handle from the shared Admin app (token verification). */
function getAdminAuth(options = {}) {
    const app = initAdminApp(options);
    const { getAuth } = require("firebase-admin/auth");
    return getAuth(app);
}

function resetAdminForTests() {
    cachedApp = null;
    initError = null;
}

module.exports = {
    APP_NAME,
    hasServiceAccountEnv,
    normalizeServiceAccount,
    validatePrivateKey,
    parseServiceAccountJson,
    initAdminApp,
    getAdminDatabase,
    getAdminAuth,
    resetAdminForTests,
};
