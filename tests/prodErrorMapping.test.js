/**
 * Bayan Space — production error-mapping regression suite.
 * Run: node tests/prodErrorMapping.test.js
 *
 * Covers the four console errors reported from https://bayan-space.vercel.app:
 *   400 VALIDATION_ERROR, 503 SERVICE_UNAVAILABLE, 401 on /audio-hub/trending,
 *   and the Google popup flow contract.
 * Static + unit assertions only; no Firebase, no network.
 */
process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-secret";
const assert = require("assert");
const fs = require("fs");
const path = require("path");

let pass = 0, fail = 0;
function t(name, fn) {
    try { fn(); pass++; console.log("  \u2713 " + name); }
    catch (e) { fail++; console.log("  \u2717 " + name + " — " + e.message); }
}

const ROOT = path.join(__dirname, "..", "..", ".."); // d:\bayan (repo root holds backend/ and bayan/)
const server = fs.readFileSync(path.join(__dirname, "..", "mainServer.js"), "utf8");
const fe = (p) => fs.readFileSync(path.join(ROOT, "bayan", "src", p), "utf8");
const signupRoute = () => {
    const s = server.indexOf('app.post("/signup"');
    return server.slice(s, server.indexOf('app.post("/username/available"'));
};

console.log("Backend /signup validation (400) — field-level contract:");

t("every validation rejection carries a `field` so the UI can point at it", () => {
    const route = signupRoute();
    for (const field of ["fullName", "password", "email", "username"]) {
        assert.ok(route.includes(`field: "${field}"`), `missing field: "${field}" in a 400`);
    }
});

t("username rejection still returns VALIDATION_ERROR (no rule weakened)", () => {
    const route = signupRoute();
    assert.ok(/norm\.ok/.test(route), "username normalization is still enforced");
    assert.ok(route.includes('code: "VALIDATION_ERROR"'));
});

t("password rules unchanged: 8-128 chars AND an uppercase letter", () => {
    assert.ok(/password\.length < 8 \|\| password\.length > 128 \|\| !\/\[A-Z\]\/\.test\(password\)/.test(signupRoute()));
});

t("email must match EMAIL_RE (still validated server-side)", () => {
    assert.ok(signupRoute().includes("EMAIL_RE.test(String(email))"));
});

t("frontend normalizes the username the same way the server does (strip leading @)", () => {
    const hook = fe("features/auth/hooks/useAuthForm.js");
    assert.ok(hook.includes('replace(/^@+/, "")'), "client must strip leading @");
});

t("client sends the exact field names the server reads", () => {
    const hook = fe("features/auth/hooks/useAuthForm.js");
    for (const k of ["fullName", "username", "password", "email", "uid"]) {
        assert.ok(hook.includes(`${k},`) || hook.includes(`${k}:`), "payload field " + k);
    }
    const sent = hook.slice(hook.indexOf("const payload = {"), hook.indexOf("};", hook.indexOf("const payload = {")));
    for (const k of ["fullName", "username", "password", "email", "uid"]) {
        assert.ok(new RegExp(`\\b${k}\\b`).test(sent), "payload must contain " + k);
    }
});

t("client maps a field-specific 400 to a field-specific Arabic message", () => {
    const hook = fe("features/auth/hooks/useAuthForm.js");
    assert.ok(hook.includes('data.field === "username"'));
    assert.ok(hook.includes('data.field === "email"'));
    assert.ok(hook.includes('data.field === "password"'));
    assert.ok(hook.includes("USERNAME_INVALID"));
});

console.log("\nBackend /signup — 400 vs 503 mapping:");

t("503 SERVICE_UNAVAILABLE is emitted ONLY for datastore access errors", () => {
    const route = signupRoute();
    const tail = route.slice(route.indexOf("} catch (err) {"));
    assert.ok(tail.includes("isDbAccessError(err)"), "503 gated on isDbAccessError");
    assert.ok(/return res\.status\(503\)\.json\(\{ success: false, code: "SERVICE_UNAVAILABLE"/.test(tail));
});

t("a non-datastore failure is 500 — never silently 200", () => {
    const route = signupRoute();
    const tail = route.slice(route.indexOf("} catch (err) {"));
    assert.ok(tail.includes("status(500)"));
    assert.ok(!/status\(200\)\.json\(\{ success: false/.test(tail));
});

t("503 body reports the failing stage (emailCheck / usernameReserve / profileWrite)", () => {
    const route = signupRoute();
    assert.ok(route.includes("let lastStage"), "stage must be tracked");
    assert.ok(route.includes("stage }"), "503 payload must include the stage");
    for (const stage of ['logStage("emailCheck")', 'logStage("usernameReserve")', 'logStage("profileWrite")']) {
        assert.ok(route.includes(stage), "missing stage marker " + stage);
    }
});

t("datastore class covers the real Firebase error shapes (403 permission / unavailable / network)", () => {
    for (const code of ["permission_denied", "PERMISSION_DENIED", "unavailable", "network"]) {
        assert.ok(server.includes('code.includes("permission")') || server.includes('code.includes("unavailable")') || server.includes('code.includes("network")'));
    }
    assert.ok(server.includes('msg.includes("permission_denied")'));
});

console.log("\n/audio-hub/trending — public read, private writes:");

t("trending has NO requireUser middleware (it is a global, non-personal aggregate)", () => {
    const i = server.indexOf('"/audio-hub/trending"');
    const block = server.slice(i - 40, i + 400);
    assert.ok(!/requireUser/.test(block), "trending must not be auth-gated");
    assert.ok(/app\.get\(\s*\n?\s*"\/audio-hub\/trending",\s*\n?\s*async\(req, res\)/.test(block) ||
        block.includes('"/audio-hub/trending",\n    async(req, res)'), "handler must be the bare async fn");
});

t("trending still tolerates datastore outages with the {status:'ok', items:[]} contract", () => {
    const i = server.indexOf('"/audio-hub/trending"');
    const block = server.slice(i, i + 2600);
    assert.ok(block.includes('status: "ok", items: [], degraded: true'));
    assert.ok(block.includes("isDbAccessError"));
});

t("library READ and WRITE stay protected by requireUser", () => {
    const libIdx = server.indexOf('"/audio-hub/library"');
    assert.ok(libIdx > 0);
    const block = server.slice(libIdx, libIdx + 900);
    assert.ok(block.includes("requireUser"), "library must remain auth-gated");
});

t("frontend sends the Bearer token on audio requests (single axios interceptor)", () => {
    const api = fe("services/api.service.js");
    assert.ok(api.includes("interceptors.request.use"));
    assert.ok(api.includes("Bearer ${token}"));
    const svc = fe("features/audio/services/audioHub.service.js");
    assert.ok(svc.includes("api.get(`${HUB_ENDPOINT}/trending`)"));
});

console.log("\nGoogle OAuth popup flow:");

t("no duplicate signInWithGoogle call (one popup per click)", () => {
    const hook = fe("features/auth/hooks/useAuthForm.js");
    const body = hook.slice(hook.indexOf("const handleGoogleAuth"));
    assert.strictEqual((body.match(/signInWithGoogle\(\)/g) || []).length, 2,
        "exactly 2 call sites: signup step 2 and the login flow");
});

t("popup-cancelled and superseded requests are swallowed, not reported as errors", () => {
    const hook = fe("features/auth/hooks/useAuthForm.js");
    assert.ok(hook.includes('"auth/popup-closed-by-user"'));
    assert.ok(hook.includes('"auth/cancelled-popup-request"'));
});

t("Google provider forces the account chooser (deterministic popup)", () => {
    assert.ok(fe("services/firebaseAuth.service.js").includes('prompt: "select_account"'));
});

t("signup flow: first click verifies Google, second click signs in a returning user", () => {
    const hook = fe("features/auth/hooks/useAuthForm.js");
    const body = hook.slice(hook.indexOf('if (type === "signup")'), hook.indexOf("// LOGIN flow"));
    assert.ok(body.includes("if (!emailGoogle)"), "step 1 guarded by missing email");
    assert.ok(body.includes("getGoogleFirebaseUser()"), "step 1 opens the popup");
    assert.ok(body.includes("signInWithGoogle()"), "step 2 calls the backend");
});

t("signup form shows a verified-Google indicator (i18n key present in ar + en)", () => {
    assert.ok(fe("features/auth/components/SignupForm.jsx").includes('t("auth.googleVerified")'));
    assert.ok(fe("i18n/locales/ar.js").includes("auth.googleVerified"));
    assert.ok(fe("i18n/locales/en.js").includes("auth.googleVerified"));
});

t("COOP note documents that the warning is not an auth failure", () => {
    assert.ok(fe("services/firebaseAuth.service.js").includes("Cross-Origin-Opener-Policy"));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
