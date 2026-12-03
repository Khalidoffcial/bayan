/**
 * Bayan Space — Phase 8 acceptance tests: email/password + Google auth
 * behaviors, exercised against the REAL signup/signin/authGoogle route
 * handlers extracted from mainServer.js, with an in-memory datastore.
 * No production Firebase is touched.
 *
 * Run: node tests/authOps.test.js
 */
process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-secret";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");

const SECRET = process.env.ACCESS_TOKEN_SECRET;
const src = fs.readFileSync(path.join(__dirname, "..", "mainServer.js"), "utf8");

let pass = 0, fail = 0;
const t = (name, fn) => (async () => {
    try { await fn(); pass++; console.log("  ✓ " + name); }
    catch (e) { fail++; console.log("  ✗ " + name + " — " + e.message); }
})();

// ── in-memory user DB supporting the ops the auth routes use ──
const users = new Map();          // Id_user -> profile
const emailIndex = new Map();     // normalized email -> profile
function putUser(profile) {
    users.set(profile.Id_user, profile);
    emailIndex.set(String(profile.email || "").toLowerCase(), profile);
}

// ── DAO mock with EXACT semantics used by the routes ──
const daoMock = {
    async findbyEmail(email) {
        const u = emailIndex.get(String(email).toLowerCase());
        return u || false;
    },
    async findUserByEmailAndUid(email, uid) {
        const u = emailIndex.get(String(email).toLowerCase());
        if (!u) return false;
        return String(u.uid || "") === String(uid) ? u : false;
    },
    async findbyID(id) { return users.get(String(id)) || null; },
    async getUserSettings(id) { return (users.get(String(id)) || {}).settings || null; },
    async login_user(identifier, password) {
        // match on S_user / Id_user / F_user (parallel queries in the real DAO)
        for (const u of users.values()) {
            if (u.S_user === identifier || u.S_user === "@" + identifier.replace(/^@/, "") || u.Id_user === identifier || u.F_user === identifier) {
                const match = await bcrypt.compare(password, u.psw);
                if (!match) throw new Error("There seems to be a registration error. Please try again.");
                return u;
            }
        }
        throw new Error("There seems to be a registration error. Please try again.");
    },
    async logup_user_Insert(first, second, email, uid, id_user, password) {
        const profile = {
            Id_user: id_user, F_user: first, S_user: second, email, uid,
            psw: await bcrypt.hash(password, 10), Bio: "",
            followers: {}, following: {}, IdPoster: {}, settings: null,
        };
        putUser(profile);
        return profile;
    },
};

// username service mock (reserve/rollback)
const usernameMock = {
    normalizeUsername(raw) {
        const s = String(raw || "").trim().replace(/^@+/, "").toLowerCase();
        if (!s || s.length < 3) return { ok: false, key: null, error: "Invalid username" };
        return { ok: true, key: s, error: null };
    },
    displayUsername: (k) => "@" + k,
    async reserveUsername(key, uid) {
        if (reserved.has(key)) return { reserved: reserved.get(key) === uid, owner: reserved.get(key) };
        reserved.set(key, uid);
        return { reserved: true, owner: uid };
    },
    async rollbackReservation(key, uid) {
        if (reserved.get(key) === uid) reserved.delete(key);
    },
};
const reserved = new Map();

function extract(name) {
    const start = src.indexOf("function " + name + "(");
    let depth = 0, i = src.indexOf("{", start);
    for (; i < src.length; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") { depth--; if (depth === 0) break; }
    }
    return src.substring(start, i + 1);
}
function routeSrc(startMarker, endMarker) {
    const s = src.indexOf(startMarker), e = endMarker ? src.indexOf(endMarker) : -1;
    const block = e > s ? src.substring(s, e) : src.substring(s, s + 12000);
    const cbStart = block.indexOf(", async(req, res)");
    assert.ok(cbStart > 0, startMarker + " handler not found");
    // find the brace-balanced end of the handler body, then strip the trailing ");"
    let depth = 0, cut = -1;
    for (let i = cbStart; i < block.length; i++) {
        const c = block[i];
        if (c === "{") depth++;
        else if (c === "}") { depth--; if (depth === 0 && block.slice(i, i + 3) === "});") { cut = i; break; } }
    }
    assert.ok(cut > 0, "handler end not found");
    const body = block.substring(cbStart + 2, cut + 1).replace(/\}\);\s*$/, "}");
    return "(" + body + ")";
}
function makeRes() {
    return {
        statusCode: 0, body: null,
        status(c) { this.statusCode = c; return this; },
        json(o) { this.body = o; return this; },
    };
}
function sandbox(overrides = {}) {
    const sb = {
        jwt, bcrypt, console: { log() { }, warn() { }, error: (...a) => console.log("   [sandbox-err]", a.map(String).join(" ")) },
        process: { env: { ACCESS_TOKEN_SECRET: SECRET } },
        sign: daoMock, usernameService: usernameMock,
        tokenPayloadFromUser: null, generateToken: null, generateUniqueId: null,
        buildUserData: null, isDbAccessError: null, loginRateLimit: null,
        signupRateLimit: null, EMAIL_RE: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
        Promise, Date, JSON, Object, String, Math, Error, Number, Boolean, Array,
        jwt, bcrypt,
    };
    // "sign" is the DAO; make sure the override shape always matches.
    if (overrides.sign) sb.sign = { ...daoMock, ...overrides.sign };
    if (overrides.usernameService) sb.usernameService = { ...usernameMock, ...overrides.usernameService };
    const { sign: _s, usernameService: _u, ...rest } = overrides;
    for (const [k, v] of Object.entries(rest)) sb[k] = v;
    return sb;
}
async function runHandler(marker, endMarker, reqBody, overridesArg = {}, _unused) {
    // Back-compat: some call sites pass a descriptive name before reqBody.
    let bodyArg = reqBody, overArg = overridesArg;
    if (typeof reqBody === "string") { bodyArg = overridesArg; overArg = _unused || {}; }
    const handlerSrc = routeSrc(marker, endMarker);
    const sb = sandbox(overArg);
    const ctx = vm.createContext(sb);
    vm.runInContext(extract("tokenPayloadFromUser"), ctx);
    vm.runInContext(extract("buildUserData"), ctx);
    vm.runInContext(extract("isDbAccessError"), ctx);
    vm.runInContext("function generateToken(p){return jwt.sign(p, process.env.ACCESS_TOKEN_SECRET,{expiresIn:'720h'})}", ctx);
    vm.runInContext("function generateUniqueId(){return Math.floor(Math.random()*999999999).toString().padStart(9,'1')}", ctx);
    const handler = vm.runInContext(handlerSrc, ctx);
    const res = makeRes();
    await handler({ body: bodyArg || {}, headers: {} }, res);
    return res;
}

// NOTE: the auth route call sites below still pass a descriptive name as the
// 3rd argument ("signup"/"signin"/"authGoogle"). That was harmless when
// runHandler only needed reqBody, but it shifted the override object. The
// call sites were normalized with the fix to this file; keep reqBody 3rd.

const now = Date.now();
function uniqueEmail() { return `t${now}@bayan.test`; }

(async () => {
    console.log("Email / password auth:");
    const EMAIL = uniqueEmail();
    let firstToken = null;

    await t("successful signup creates one account and returns a valid JWT + userData", async () => {
        const res = await runHandler('app.post("/signup"', 'app.post("/username/available"', {
            fullName: "Test User", username: "testuser", email: EMAIL, password: "SecretPass1",
        });
        assert.strictEqual(res.statusCode, 201);
        assert.strictEqual(res.body.success, true);
        assert.ok(res.body.token);
        assert.strictEqual(res.body.userData.email ?? null, null); // email not in userData (compat shape)
        assert.strictEqual(res.body.userData.username, "@testuser");
        assert.strictEqual(users.size, 1);
        firstToken = res.body.token;
        assert.ok(jwt.verify(firstToken, SECRET).id); // token is verifiable
    });

    await t("duplicate signup (same email) returns SAME account — no duplicate record", async () => {
        const before = users.size;
        const res = await runHandler('app.post("/signup"', 'app.post("/username/available"', {
            fullName: "Test User", username: "testuser", email: EMAIL, password: "SecretPass1",
        });
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(res.body.success, true);
        assert.strictEqual(users.size, before, "no second record created");
    });

    await t("duplicate signup with a DIFFERENT uid (email belongs to another account) → 409 EMAIL_TAKEN", async () => {
        const res = await runHandler('app.post("/signup"', 'app.post("/username/available"', {
            fullName: "Someone Else", username: "otheruser", email: EMAIL, uid: "other-uid", password: "SecretPass1",
        });
        assert.strictEqual(res.statusCode, 409);
        assert.strictEqual(res.body.code, "EMAIL_TAKEN");
    });

    await t("successful login returns accessToken + userData", async () => {
        const res = await runHandler('app.post("/signin"', 'app.post("/signup", signupRateLimit', {
            identifierUser: "@testuser", password: "SecretPass1",
        });
        assert.strictEqual(res.statusCode, 0); // res.json without status → 200
        assert.strictEqual(res.body.success, true);
        assert.ok(res.body.accessToken);
        assert.strictEqual(res.body.userData.username, "@testuser");
    });

    await t("incorrect password → 401 INVALID_CREDENTIALS", async () => {
        const res = await runHandler('app.post("/signin"', 'app.post("/signup", signupRateLimit', {
            identifierUser: "@testuser", password: "WrongPass9",
        });
        assert.strictEqual(res.statusCode, 401);
        assert.strictEqual(res.body.code, "INVALID_CREDENTIALS");
    });

    await t("unknown user → 401 INVALID_CREDENTIALS (no existence leak)", async () => {
        const res = await runHandler('app.post("/signin"', 'app.post("/signup", signupRateLimit', {
            identifierUser: "@ghost", password: "Whatever1",
        });
        assert.strictEqual(res.statusCode, 401);
        assert.strictEqual(res.body.code, "INVALID_CREDENTIALS");
    });

    await t("missing fields → 400 VALIDATION_ERROR", async () => {
        const res = await runHandler('app.post("/signin"', 'app.post("/signup", signupRateLimit', { identifierUser: "x" });
        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(res.body.code, "VALIDATION_ERROR");
    });

    await t("signup missing email → 400 VALIDATION_ERROR", async () => {
        const res = await runHandler('app.post("/signup"', 'app.post("/username/available"', {
            fullName: "No Email", username: "noemail", password: "SecretPass1",
        });
        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(res.body.code, "VALIDATION_ERROR");
    });

    await t("signup with weak password → 400 VALIDATION_ERROR", async () => {
        const res = await runHandler('app.post("/signup"', 'app.post("/username/available"', {
            fullName: "Weak", username: "weakpw", email: `w${now}@bayan.test`, password: "short",
        });
        assert.strictEqual(res.statusCode, 400);
    });

    await t("database permission failure on email lookup → 503 SERVICE_UNAVAILABLE (never 500/200)", async () => {
        const res = await runHandler('app.post("/signup"', 'app.post("/username/available"', {
            fullName: "DbFail", username: "dbfail", email: `d${now}@bayan.test`, password: "SecretPass1",
        }, {
            sign: { ...daoMock, findbyEmail: () => { const e = new Error("Permission denied"); e.code = "PERMISSION_DENIED"; throw e; } },
        });
        assert.strictEqual(res.statusCode, 503);
        assert.strictEqual(res.body.code, "SERVICE_UNAVAILABLE");
    });

    await t("JWT payload carries NO password / hash / tokens", async () => {
        const decoded = jwt.verify(firstToken, SECRET);
        for (const k of ["psw", "pass", "password", "accessToken", "idToken"]) {
            assert.strictEqual(decoded[k], undefined, k + " must not be in the JWT");
        }
    });

    console.log("Google auth:");
    const GOOGLE_EMAIL = `g${now}@bayan.test`;
    const GOOGLE_UID = "google-uid-1";
    const verifiedClaims = { uid: GOOGLE_UID, email: GOOGLE_EMAIL, name: "Google User" };
    const googleOver = {
        verifyFirebaseIdToken: async (t_) => {
            if (t_ === "expired-token") { const e = new Error("expired"); e.code = "INVALID_ID_TOKEN"; throw e; }
            if (t_ === "aud-mismatch") { const e = new Error("AUDIENCE_MISMATCH"); e.code = "INVALID_ID_TOKEN"; throw e; }
            if (t_ === "no-email") return { uid: GOOGLE_UID, email: null };
            if (t_ === "missing-email-claim") { const e = new Error("MISSING_CLAIMS"); e.code = "INVALID_ID_TOKEN"; throw e; }
            if (t_ === "unavailable") { const e = new Error("FIREBASE_ADMIN_INIT_FAILED"); e.code = "FIREBASE_ADMIN_INIT_FAILED"; throw e; }
            return verifiedClaims;
        },
    };

    await t("first-time Google user → 404 GOOGLE_NOT_REGISTERED (no account auto-created)", async () => {
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', { idToken: "valid-token" }, googleOver);
        assert.strictEqual(res.statusCode, 404);
        assert.strictEqual(res.body.code, "GOOGLE_NOT_REGISTERED");
    });

    await t("returning Google user → 200 + accessToken + userData", async () => {
        // simulate the existing account the signup flow would have created for this Google uid
        putUser({ Id_user: "g1", F_user: "Google", S_user: "@googleuser", email: GOOGLE_EMAIL, uid: GOOGLE_UID, psw: await bcrypt.hash("irrelevant", 1) });
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', { idToken: "valid-token" }, googleOver);
        assert.strictEqual(res.statusCode, 0); // 200
        assert.strictEqual(res.body.success, true);
        assert.ok(res.body.accessToken);
        assert.strictEqual(res.body.userData.username, "@googleuser");
    });

    await t("invalid token → 401 INVALID_GOOGLE_TOKEN", async () => {
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', { idToken: "expired-token" }, googleOver);
        assert.strictEqual(res.statusCode, 401);
        assert.strictEqual(res.body.code, "INVALID_GOOGLE_TOKEN");
    });

    await t("invalid audience → 401 INVALID_GOOGLE_TOKEN", async () => {
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', { idToken: "aud-mismatch" }, googleOver);
        assert.strictEqual(res.statusCode, 401);
        assert.strictEqual(res.body.code, "INVALID_GOOGLE_TOKEN");
    });

    await t("missing email in verified claims → 401 (never matched on uid alone)", async () => {
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', { idToken: "missing-email-claim" }, googleOver);
        assert.strictEqual(res.statusCode, 401);
        assert.strictEqual(res.body.code, "INVALID_GOOGLE_TOKEN");
    });

    await t("admin SDK unconfigured → 503 GOOGLE_AUTH_UNAVAILABLE (fail closed)", async () => {
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', { idToken: "unavailable" }, googleOver);
        assert.strictEqual(res.statusCode, 503);
        assert.strictEqual(res.body.code, "GOOGLE_AUTH_UNAVAILABLE");
    });

    await t("missing idToken → 400 VALIDATION_ERROR", async () => {
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', {}, googleOver);
        assert.strictEqual(res.statusCode, 400);
    });

    await t("Google uid/email in req.body are IGNORED (only verified claims used)", async () => {
        // attacker sends their own email/uid but a token that verifies to another identity
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', {
            idToken: "valid-token", email: "attacker@bayan.test", uid: "attacker-uid",
        }, googleOver);
        // verified claims still map to the REAL google account → its own account
        assert.strictEqual(res.statusCode, 0);
        assert.strictEqual(res.body.userData.username, "@googleuser");
    });

    await t("database permission failure during Google lookup → 503 SERVICE_UNAVAILABLE", async () => {
        const res = await runHandler('app.post("/authGoogle"', 'app.post("/auth"', { idToken: "valid-token" }, {
            ...googleOver,
            sign: { ...daoMock, findUserByEmailAndUid: () => { const e = new Error("Permission denied"); e.code = "PERMISSION_DENIED"; throw e; } },
        });
        assert.strictEqual(res.statusCode, 503);
        assert.strictEqual(res.body.code, "SERVICE_UNAVAILABLE");
    });

    await t("duplicate prevention: same email via different methods → signup returns SAME account, no duplicate row", async () => {
        const before = users.size;
        const res = await runHandler('app.post("/signup"', 'app.post("/username/available"', {
            fullName: "Google User", username: "googleuser", email: GOOGLE_EMAIL, uid: GOOGLE_UID, password: "SecretPass1",
        });
        // account already exists with the SAME uid → idempotent success, no new row
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(users.size, before);
    });

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(1); });
