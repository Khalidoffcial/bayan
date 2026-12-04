/**
 * Real-time username availability + signup integrity.
 * Run: node tests/usernameAvailability.test.js
 *
 * Covers: available / taken / dotted username / case-insensitive duplicates /
 * invalid chars / stale-response handling (client contract) / Firebase failure
 * mapped to 503 (never "available") / concurrent signup reservation.
 */
process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-secret";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const Module = require("module");

let pass = 0, fail = 0;
const t = async (name, fn) => {
    try { await fn(); pass++; console.log("  \u2713 " + name); }
    catch (e) { fail++; console.log("  \u2717 " + name + " — " + e.message); }
};

const ROOT = path.join(__dirname, "..");
const SVC = path.join(ROOT, "datastore", "username.service.js");
const server = fs.readFileSync(path.join(ROOT, "mainServer.js"), "utf8");

/** Load the REAL username service against an in-memory RTDB. */
function loadService({ index = {}, profiles = {}, failIndex = false }) {
    const store = new Map();
    for (const [k, v] of Object.entries(index)) store.set(`username_index/${k}`, v);
    for (const [k, v] of Object.entries(profiles)) store.set(`user_data/Profile/${k}`, v);

    const mkSnap = (v) => ({ exists: () => v !== undefined, val: () => (v === undefined ? null : v) });
    const fake = {
        db: {},
        ref: (_db, p) => ({ path: p }),
        get: async (r) => {
            if (failIndex && r.path.startsWith("username_index")) {
                const e = new Error("Permission denied"); e.code = "PERMISSION_DENIED"; throw e;
            }
            return mkSnap(store.get(r.path));
        },
        set: async (r, v) => { if (v === null) store.delete(r.path); else store.set(r.path, v); },
        update: async (r, v) => store.set(r.path, { ...(store.get(r.path) || {}), ...v }),
        // serial-queued transactions = RTDB semantics at this scale
        runTransaction: async (tref, fn) => {
            const cur = store.get(tref.path);
            const next = fn(cur); // real SDK passes the RAW value, not a snapshot
            // firebase/database & firebase-admin both resolve with
            // { committed, snapshot } — mirror that exactly.
            if (next === undefined) return { committed: false, snapshot: mkSnap(cur) };
            if (next === null) store.delete(tref.path); else store.set(tref.path, next);
            return { committed: true, snapshot: mkSnap(next) };
        },
    };

    // Unique mock path per call: Node caches a resolved module by path, so a
    // shared filename would hand later cases the FIRST fake's exports.
    const MOCK = path.join(ROOT, "datastore", `_mock_username_svc_${Date.now()}_${Math.random().toString(36).slice(2)}.js`);
    fs.writeFileSync(MOCK, "module.exports = global.__mockUsernameSvc;");
    global.__mockUsernameSvc = fake;
    const origResolve = Module._resolveFilename;
    Module._resolveFilename = function (request, ...args) {
        if (request === "./firebase") {
            try { return origResolve.call(this, MOCK, ...args); } catch { /* fallthrough */ }
        }
        return origResolve.call(this, request, ...args);
    };
    let svc;
    try {
        for (const k of Object.keys(require.cache)) if (k.includes("username.service") || k.includes("_mock_username_svc")) delete require.cache[k];
        svc = require(SVC);
    } finally {
        Module._resolveFilename = origResolve;
        try { fs.unlinkSync(MOCK); } catch { /* ignore */ }
    }
    return { svc, store };
}

/** Run the REAL availability handler, called the way the route calls it. */
function runAvailability(rawUsername, { service }) {
    const src = server;
    const start = src.indexOf("async function handleUsernameAvailability(");
    assert.ok(start > 0, "handleUsernameAvailability must exist");
    let depth = 0, i = src.indexOf("{", start), end = -1;
    for (; i < src.length; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    const body = src.substring(start, end);
    const sb = {
        usernameService: service,
        isDbAccessError: (err) => {
            const c = String((err && err.code) || "").toLowerCase();
            const m = String((err && err.message) || "").toLowerCase();
            return c.includes("permission") || c.includes("unavailable") || m.includes("permission denied");
        },
        console: { error() { }, warn() { }, log() { } },
        Promise, String, JSON, Object, Error,
    };
    const ctx = vm.createContext(sb);
    const handler = vm.runInContext("(" + body + ")", ctx);
    const res = {
        statusCode: 0, body: null,
        status(c) { this.statusCode = c; return this; },
        json(o) { this.body = o; return this; },
    };
    return handler(rawUsername, res).then(() => res);
}

(async () => {
    console.log("Normalization (shared with /signup):");
    const { svc: normSvc } = loadService({});
    await t("keeps dots and digits: kk.7halid300300 is VALID", () => {
        const r = normSvc.normalizeUsername("kk.7halid300300");
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.key, "kk.7halid300300");
    });
    await t("uppercase folds to lowercase (Khaled → khaled)", () => {
        assert.strictEqual(normSvc.normalizeUsername("Khaled").key, "khaled");
        assert.strictEqual(normSvc.normalizeUsername("KHALED").key, "khaled");
    });
    await t("Arabic letters accepted, diacritics stripped", () => {
        assert.strictEqual(normSvc.normalizeUsername("أَحْمَد").key, "أحمد");
    });
    await t("rejects whitespace-only, too short, too long, .. and __ and symbols", () => {
        for (const bad of ["   ", "ab", "a".repeat(31), "a..b", "a__b", "bad name!", "x-y", "@"])
            assert.strictEqual(normSvc.normalizeUsername(bad).ok, false, bad + " must be invalid");
    });
    await t("internal whitespace is REMOVED (existing policy, unchanged)", () => {
        const r = normSvc.normalizeUsername("Ahmed Ali");
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.key, "ahmedali");
    });

    console.log("\nAvailability endpoint — response contract:");
    await t("available username → { valid:true, available:true }", async () => {
        const { svc } = loadService({ index: {}, profiles: {} });
        const res = await runAvailability("kk.7halid300300", { service: svc });
        assert.strictEqual(res.statusCode, 0); // 200
        assert.deepStrictEqual(
            { valid: res.body.valid, available: res.body.available },
            { valid: true, available: true }
        );
        // legacy aliases preserved for the old client
        assert.strictEqual(res.body.success, true);
    });

    await t("registered username → { valid:true, available:false }", async () => {
        const { svc } = loadService({
            index: { khaled: { uid: "100000001" } },
            profiles: { "100000001": { Id_user: "100000001", S_user: "@khaled" } },
        });
        const res = await runAvailability("KHALED", { service: svc });
        assert.strictEqual(res.body.valid, true);
        assert.strictEqual(res.body.available, false);
    });

    await t("uppercase/lowercase collide (no second account possible)", async () => {
        const { svc } = loadService({
            index: { khaled: { uid: "100000001" } },
            profiles: { "100000001": { Id_user: "100000001" } },
        });
        for (const v of ["khaled", "Khaled", "kHaLeD", " KHALED "]) {
            const res = await runAvailability(v, { service: svc });
            assert.strictEqual(res.body.available, false, v + " must be taken");
        }
    });

    await t("dotted username already taken is reported taken", async () => {
        const { svc } = loadService({
            index: { "kk.7halid300300": { uid: "100000002" } },
            profiles: { "100000002": { Id_user: "100000002" } },
        });
        const res = await runAvailability("kk.7halid300300", { service: svc });
        assert.strictEqual(res.body.available, false);
    });

    await t("invalid username → 400 { valid:false, available:null }", async () => {
        const { svc } = loadService({});
        const res = await runAvailability("ab", { service: svc });
        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(res.body.valid, false);
        assert.strictEqual(res.body.available, null);
        assert.strictEqual(res.body.code, "INVALID_USERNAME");
    });

    await t("empty/missing username → 400 (never a request-free 'available')", async () => {
        const { svc } = loadService({});
        for (const q of [{}, { username: "" }, { username: "   " }]) {
            const res = await runAvailability(q, { service: svc });
            assert.strictEqual(res.statusCode, 400);
            assert.strictEqual(res.body.available, null);
        }
    });

    await t("Firebase failure → 503 and available:null — NEVER available:true", async () => {
        const { svc } = loadService({ failIndex: true });
        const res = await runAvailability("khaled", { service: svc });
        assert.strictEqual(res.statusCode, 503);
        assert.strictEqual(res.body.available, null);
        assert.strictEqual(res.body.code, "SERVICE_UNAVAILABLE");
    });

    console.log("\nStale reservation handling:");
    await t("index claims a uid with NO profile → available (stale reservation freed)", async () => {
        const { svc } = loadService({ index: { ghost: { uid: "999" } }, profiles: {} });
        const res = await runAvailability("ghost", { service: svc });
        assert.strictEqual(res.body.available, true);
    });

    console.log("\nSignup integrity (atomic reservation):");
    await t("two simultaneous signups for one username → exactly ONE wins", async () => {
        const { svc } = loadService({});
        const results = await Promise.all([
            svc.reserveUsername("race.test", "uid-A"),
            svc.reserveUsername("race.test", "uid-B"),
        ]);
        const winners = results.filter((r) => r.reserved);
        assert.strictEqual(winners.length, 1, "exactly one reservation may commit");
    });

    await t("a reservation never overwrites an existing owner", async () => {
        const { svc } = loadService({ index: { taken: { uid: "uid-owner" } } });
        const r = await svc.reserveUsername("taken", "uid-attacker");
        assert.strictEqual(r.reserved, false);
        assert.strictEqual(r.owner, "uid-owner");
    });

    await t("the same owner may re-reserve (idempotent retry)", async () => {
        const { svc } = loadService({ index: { mine: { uid: "uid-A" } } });
        const r = await svc.reserveUsername("mine", "uid-A");
        assert.strictEqual(r.reserved, true);
    });

    t("signup still rechecks uniqueness server-side before creating (route contract)", async () => {
        const route = server.slice(server.indexOf('app.post("/signup"'), server.indexOf('app.post("/username/available"'));
        const reserveIdx = route.indexOf("reserveUsername(usernameKey, uniqueId)");
        const insertIdx = route.indexOf("sign.logup_user_Insert(");
        if (!(reserveIdx > 0 && insertIdx > reserveIdx)) throw new Error("reservation must precede the profile write");
        if (!route.includes('code: "USERNAME_TAKEN"')) throw new Error("409 USERNAME_TAKEN missing");
    });

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(1); });
