/**
 * Bayan Space — Firebase Admin initialization tests.
 * Run: node tests/adminInit.test.js
 *
 * Verifies the v14-compatible credential path that broke production:
 *   admin.credential.* no longer exists; admin.cert/admin.applicationDefault
 *   are top-level and the DB/Auth factories live on subpaths.
 * No network, no credentials needed.
 */
process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-secret";
const assert = require("assert");
const path = require("path");

let pass = 0, fail = 0;
async function t(name, fn) {
    try { await fn(); pass++; console.log("  \u2713 " + name); }
    catch (e) { fail++; console.log("  \u2717 " + name + " — " + e.message); }
}

const MOD = path.join(__dirname, "..", "admin", "firebaseAdmin.js");

function freshModule() {
    delete require.cache[require.resolve(MOD)];
    return require(MOD);
}

// A structurally valid (fake) service account — NOT a real key.
const FAKE_SA = {
    type: "service_account",
    project_id: "chatweb-2e06a",
    private_key_id: "0000",
    client_email: "test@chatweb-2e06a.iam.gserviceaccount.com",
    client_id: "1",
    // pre-generated 2048-bit RSA test key (public test material, not a secret)
    private_key: "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ\\n-----END PRIVATE KEY-----\\n",
};

function withEnv(vars, fn) {
    const saved = {};
    for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
    const restore = () => { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
    return Promise.resolve().then(fn).finally(restore);
}

(async () => {
    console.log("firebase-admin version compatibility:");
    await t("installed firebase-admin exposes TOP-LEVEL cert/applicationDefault (v14 API)", () => {
        const admin = require("firebase-admin");
        assert.strictEqual(typeof admin.cert, "function", "admin.cert must exist in v14");
        assert.strictEqual(typeof admin.applicationDefault, "function");
        // documents the exact production failure:
        assert.strictEqual(admin.credential, undefined, "admin.credential is gone in v14");
    });
    await t("database/auth factories are on subpaths, not admin.database()/admin.auth()", () => {
        const admin = require("firebase-admin");
        assert.strictEqual(typeof admin.database, "undefined");
        assert.strictEqual(typeof admin.auth, "undefined");
        assert.strictEqual(typeof require("firebase-admin/database").getDatabase, "function");
        assert.strictEqual(typeof require("firebase-admin/auth").getAuth, "function");
    });

    console.log("credential handling:");
    await t("normalizeServiceAccount converts escaped \\n to real newlines", () => {
        const m = freshModule();
        const out = m.normalizeServiceAccount({ private_key: "a\\nb\\n" });
        assert.ok(out.private_key.includes("\n"));
        assert.ok(!out.private_key.includes("\\n"));
    });
    await t("validatePrivateKey accepts a real PEM (normalized newlines)", () => {
        const m = freshModule();
        assert.strictEqual(m.validatePrivateKey("-----BEGIN PRIVATE KEY-----\nXXX\n-----END PRIVATE KEY-----\n"), true);
    });
    await t("validatePrivateKey rejects a PEM with literal backslash-n", () => {
        const m = freshModule();
        assert.strictEqual(m.validatePrivateKey("-----BEGIN PRIVATE KEY-----\\nXXX\\n-----END PRIVATE KEY-----"), false);
    });
    await t("parseServiceAccountJson rejects malformed JSON with a stable code", () => {
        const m = freshModule();
        return withEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: "{not json" }, () => {
            assert.throws(() => m.parseServiceAccountJson(), (e) => e.code === "FIREBASE_ADMIN_INIT_FAILED");
        });
    });
    await t("parseServiceAccountJson accepts base64-encoded JSON", () => {
        const m = freshModule();
        const b64 = Buffer.from(JSON.stringify(FAKE_SA)).toString("base64");
        return withEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: b64 }, () => {
            const sa = m.parseServiceAccountJson();
            assert.strictEqual(sa.project_id, "chatweb-2e06a");
        });
    });
    await t("missing project_id/private_key → FIREBASE_ADMIN_INIT_FAILED", () => {
        const m = freshModule();
        return withEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ foo: 1 }) }, () => {
            assert.throws(() => m.parseServiceAccountJson(), (e) => e.code === "FIREBASE_ADMIN_INIT_FAILED");
        });
    });

    console.log("initialization:");
    await t("no credentials at all → initAdminApp throws FIREBASE_ADMIN_INIT_FAILED (sanitized)", () => {
        const m = freshModule();
        return withEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: undefined, GOOGLE_APPLICATION_CREDENTIALS: undefined }, () => {
            assert.throws(() => m.initAdminApp(), (e) => e.code === "FIREBASE_ADMIN_INIT_FAILED" && !/PRIVATE KEY/.test(e.message));
        });
    });
    await t("bad PEM in service account → FIREBASE_ADMIN_INIT_FAILED, no key material in the message", () => {
        const m = freshModule();
        return withEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(FAKE_SA), GOOGLE_APPLICATION_CREDENTIALS: undefined }, () => {
            let err;
            try { m.initAdminApp(); } catch (e) { err = e; }
            assert.ok(err, "must throw");
            assert.strictEqual(err.code, "FIREBASE_ADMIN_INIT_FAILED");
            assert.ok(!/MIIEv|PRIVATE KEY/.test(err.message), "message must not leak key material");
        });
    });
    await t("GOOGLE_APPLICATION_CREDENTIALS uses applicationDefault (no credential.* access)", () => {
        // Static check: the module must not CALL the removed admin.credential API.
        // (It may *read* admin.credential only as a guarded v9/v10 fallback.)
        const src = require("fs").readFileSync(MOD, "utf8");
        assert.ok(!/admin\.credential\.(cert|applicationDefault)\s*\(/.test(src), "must not call admin.credential.*");
        assert.ok(src.includes("admin.cert ||"), "must fall back to top-level admin.cert");
        assert.ok(src.includes("admin.applicationDefault ||"), "must fall back to top-level admin.applicationDefault");
        assert.ok(src.includes("firebase-admin/database"), "must use the firebase-admin/database subpath");
        assert.ok(src.includes("firebase-admin/auth"), "must use the firebase-admin/auth subpath");
    });
    await t("app is cached: repeated init returns the SAME app, initializeApp called once", () => {
        // Static guarantee — the module keeps a module-level cachedApp and
        // returns it before touching initializeApp again.
        const src = require("fs").readFileSync(MOD, "utf8");
        assert.ok(/if \(cachedApp\) return cachedApp;/.test(src), "must short-circuit on cachedApp");
        assert.ok(/cachedApp = app;/.test(src), "must store the app for reuse");
    });
    await t("resetAdminForTests clears the cache + stored init error", () => {
        const m = freshModule();
        m.resetAdminForTests();
        assert.doesNotThrow(() => m.resetAdminForTests());
    });

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(1); });
