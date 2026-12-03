/**
 * Startup smoke test — boots the REAL mainServer.js in three configurations
 * and asserts the process becomes healthy without any optional service:
 *   1. no Firebase admin credentials (local/dev shape)
 *   2. malformed FIREBASE_SERVICE_ACCOUNT_JSON (must log sanitized, stay up)
 *   3. no Redis, no LibreTranslate (both optional)
 * No production Firebase is touched; the port is a local ephemeral one.
 *
 * Run: node tests/startupSmoke.test.js
 */
process.env.PORT = process.env.SMOKE_PORT || "4397";
process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "smoke-secret";
process.env.REDIS_URL = "";
process.env.LIBRETRANSLATE_URL = "";
process.env.CONTENT_ENGINE_ENABLED = "false";
delete process.env.GOOGLE_APPLICATION_CREDENTIALS;

const assert = require("assert");
const path = require("path");
const http = require("http");

let pass = 0, fail = 0;
function t(name, fn) {
    try { fn(); pass++; console.log("  \u2713 " + name); }
    catch (e) { fail++; console.log("  \u2717 " + name + " — " + e.message); }
}

function get(pathname, port) {
    return new Promise((resolve, reject) => {
        const req = http.get({ host: "127.0.0.1", port: port || process.env.PORT, path: pathname, timeout: 8000 }, (res) => {
            let body = "";
            res.on("data", (d) => (body += d));
            res.on("end", () => resolve({ status: res.statusCode, body }));
        });
        req.on("error", reject);
        req.on("timeout", () => req.destroy(new Error("timeout")));
    });
}

function waitForListen() {
    // retained for documentation; boot() polls /health directly
    return Promise.resolve();
}

async function boot(scenario) {
    const label = typeof scenario === "string" ? scenario : "(scenario)";
    console.log(`\nBoot: ${label}`);
    // Each configuration must run in a FRESH process: mainServer.js caches
    // the firebase module, sockets and the port. Spawn a child that loads
    // mainServer.js with the scenario's env and prints its logs.
    const { spawn } = require("child_process");
    const env = { ...process.env };
    if (scenario.env) Object.assign(env, scenario.env);
    for (const k of scenario.unset || []) delete env[k];

    const child = spawn(process.execPath, [path.join(__dirname, "..", "mainServer.js")], {
        env,
        cwd: path.join(__dirname, ".."),
        stdio: ["ignore", "pipe", "pipe"],
    });
    const logs = [];
    child.stdout.on("data", (d) => logs.push(String(d)));
    child.stderr.on("data", (d) => logs.push(String(d)));

    let health;
    try {
        const started = Date.now();
        for (;;) {
            try {
                const r = await get("/health", env.PORT);
                if (r.status === 200) { health = r; break; }
            } catch (_) { /* not up yet */ }
            if (Date.now() - started > 25000) throw new Error("server did not start in time");
            await new Promise((r) => setTimeout(r, 400));
        }
        // give the child a moment to flush the remaining startup logs
        await new Promise((r) => setTimeout(r, 700));
    } finally {
        child.kill("SIGKILL");
        await new Promise((r) => setTimeout(r, 300));
    }
    return { health, logs: logs.join("\n") };
}

(async () => {
    // ── 1. no credentials ──────────────────────────────────────────────
    const a = await boot({
        env: { PORT: "4397", FIREBASE_SERVICE_ACCOUNT_JSON: undefined },
        unset: ["FIREBASE_SERVICE_ACCOUNT_JSON", "GOOGLE_APPLICATION_CREDENTIALS"],
    });
    t("GET /health → 200 with no Redis and no LibreTranslate", () => {
        assert.strictEqual(a.health.status, 200);
        const b = JSON.parse(a.health.body);
        assert.strictEqual(b.status, "ok");
    });
    t("server logs the Redis memory-cache fallback (optional service)", () => {
        assert.ok(/Memory Cache/i.test(a.logs), "expected a Memory Cache fallback log");
    });
    t("no LibreTranslate failure prevents startup", () => {
        assert.strictEqual(a.health.status, 200);
    });
    t("no credentials → no password/key material logged", () => {
        assert.ok(!/BEGIN PRIVATE KEY/.test(a.logs));
        assert.ok(!/FIREBASE_SERVICE_ACCOUNT_JSON=/.test(a.logs));
    });

    // ── 2. malformed service account ───────────────────────────────────
    const b = await boot({
        env: { PORT: "4398", FIREBASE_SERVICE_ACCOUNT_JSON: "{ this is not json" },
        unset: ["GOOGLE_APPLICATION_CREDENTIALS"],
    });
    t("malformed credentials → server still healthy (no crash)", () => {
        assert.strictEqual(b.health.status, 200);
    });
    t("malformed credentials → sanitized diagnostic logged, no key echoed", () => {
        assert.ok(/FIREBASE_ADMIN_INIT_FAILED/.test(b.logs), "expected a FIREBASE_ADMIN_INIT_FAILED diagnostic");
        assert.ok(!/BEGIN PRIVATE KEY/.test(b.logs));
    });
    t("malformed credentials → user DB explicitly reported as CLIENT SDK fallback", () => {
        assert.ok(/CLIENT SDK/i.test(b.logs), "operator must be told the admin channel is off");
    });

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(1); });
