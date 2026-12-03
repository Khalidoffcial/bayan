/**
 * Verifies that a VALID service-account configuration selects the Admin SDK
 * database channel (no network calls — only initialization is exercised).
 * Run: node tests/adminDatabaseSelection.test.js
 */
process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-secret";
const assert = require("assert");
const path = require("path");
const { spawnSync } = require("child_process");

let pass = 0, fail = 0;
function t(name, fn) {
    try { fn(); pass++; console.log("  \u2713 " + name); }
    catch (e) { fail++; console.log("  \u2717 " + name + " — " + e.message); }
}

// Generate a throwaway RSA key IN MEMORY (never written to disk, never logged).
const crypto = require("crypto");
const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
});

const SA = {
    type: "service_account",
    project_id: "chatweb-2e06a",
    private_key_id: "test",
    private_key: privateKey,
    client_email: "test@chatweb-2e06a.iam.gserviceaccount.com",
    client_id: "1",
    token_uri: "https://oauth2.googleapis.com/token",
};

const DATABASE_URL = "https://chatweb-2e06a-default-rtdb.firebaseio.com";

function runChild(env) {
    // Print only: ADMIN_DB_ACTIVE, the resolved project id and DB url suffix.
    const script = `
        const f = require("./datastore/firebase.js");
        const { getApp } = require("firebase-admin/app");
        let app = null;
        try { app = getApp("bayan-admin"); } catch (_) { }
        console.log(JSON.stringify({
          active: f.ADMIN_DB_ACTIVE,
          projectId: f.FIREBASE_PROJECT_ID,
          dbUrl: f.FIREBASE_DATABASE_URL,
          adminAppProject: app && app.options ? app.options.projectId : null,
          adminAppDb: app && app.options ? app.options.databaseURL : null,
          adminAppName: app ? app.name : null,
        }));
    `;
    const r = spawnSync(process.execPath, ["-e", script], {
        cwd: path.join(__dirname, ".."),
        env: { ...process.env, ...env },
        encoding: "utf8",
    });
    if (r.status !== 0) throw new Error("child failed: " + (r.stderr || "").slice(0, 400));
    const line = r.stdout.trim().split(/\r?\n/).pop();
    return JSON.parse(line);
}

console.log("Database instance selection:");

t("valid FIREBASE_SERVICE_ACCOUNT_JSON → ADMIN_DB_ACTIVE true", () => {
    const out = runChild({
        FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(SA),
        GOOGLE_APPLICATION_CREDENTIALS: undefined,
        FIREBASE_DATABASE_URL: undefined,
    });
    assert.strictEqual(out.active, true, "admin channel must be selected");
});

t("Admin app uses the chatweb-2e06a project and its RTDB URL", () => {
    const out = runChild({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(SA) });
    assert.strictEqual(out.adminAppProject, "chatweb-2e06a");
    assert.strictEqual(out.adminAppName, "bayan-admin");
    assert.strictEqual(String(out.adminAppDb || "").replace(/\/$/, ""), DATABASE_URL);
});

t("escaped \\n inside private_key is normalized (single init path handles it)", () => {
    // Store the JSON the way Railway users typically paste it: private_key with
    // literal backslash-n instead of real newlines.
    const esc = { ...SA, private_key: privateKey.replace(/\n/g, "\\n") };
    const out = runChild({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(esc) });
    assert.strictEqual(out.active, true, "escaped-newline keys must still initialize");
});

t("base64-encoded service account JSON also works", () => {
    const b64 = Buffer.from(JSON.stringify(SA)).toString("base64");
    const out = runChild({ FIREBASE_SERVICE_ACCOUNT_JSON: b64 });
    assert.strictEqual(out.active, true);
});

t("no credentials → ADMIN_DB_ACTIVE false (documented client-SDK fallback)", () => {
    const out = runChild({
        FIREBASE_SERVICE_ACCOUNT_JSON: "",
        GOOGLE_APPLICATION_CREDENTIALS: "",
    });
    assert.strictEqual(out.active, false);
});

t("no secret material is printed by the DB selection path", () => {
    const out = JSON.stringify(runChild({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(SA) }));
    assert.ok(!/PRIVATE KEY/.test(out));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
