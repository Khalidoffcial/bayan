/**
 * Email lookup resilience — the signup/login hot path.
 * Run: node tests/emailLookup.test.js
 *
 * Production symptom this pins:
 *   "Signup error at stage=validated: Permission denied"
 * i.e. the FIRST datastore read in /signup is the duplicate-email query.
 * A query rejected by the database (missing .indexOn, or an unauthorized
 * channel) must not be the only way to find a user — the DAO falls back to a
 * full-profile scan so a missing index can never break signup.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

let pass = 0, fail = 0;
const t = async (name, fn) => {
    try { await fn(); pass++; console.log("  \u2713 " + name); }
    catch (e) { fail++; console.log("  \u2717 " + name + " — " + e.message); }
};

const DAO = path.join(__dirname, "..", "datastore", "signin_signupDao_firebase.js");
const src = fs.readFileSync(DAO, "utf8");

// ── in-memory fake for datastore/firebase ────────────────────────────────
function loadDao({ rows, queryThrows }) {
    const store = { "user_data/Profile": rows };
    const snapOf = (v) => ({
        exists: () => v !== undefined && v !== null,
        val: () => (v === undefined ? null : v),
    });
    const fake = {
        db: {},
        ref: (_db, p) => ({ path: p }),
        get: async (r) => {
            // A query descriptor carries __query=true; the plain ref does not.
            if (r && r.__query) {
                if (queryThrows) {
                    const e = new Error(queryThrows.message);
                    e.code = queryThrows.code;
                    throw e;
                }
                // emulate equalTo filtering
                const all = store["user_data/Profile"] || {};
                const hits = {};
                for (const [uid, row] of Object.entries(all)) {
                    if (String(row[r.__child] || "") === r.__value) hits[uid] = row;
                }
                return snapOf(Object.keys(hits).length ? hits : undefined);
            }
            return snapOf(store[r.path]);
        },
        set: async () => { },
        update: async () => { },
        query: (r, ...ops) => {
            const q = { ...r, __query: true };
            for (const op of ops) {
                if (op.__op === "orderByChild") q.__child = op.c;
                if (op.__op === "equalTo") q.__value = op.v;
            }
            return q;
        },
        orderByChild: (c) => ({ __op: "orderByChild", c }),
        equalTo: (v) => ({ __op: "equalTo", v }),
        runTransaction: async () => ({ committed: false }),
    };

    const MOCK = path.join(__dirname, "..", "datastore", "_mock_fb_email_test.js");
    fs.writeFileSync(MOCK, "module.exports = global.__mockFbEmail;");
    global.__mockFbEmail = fake;
    const origResolve = Module._resolveFilename;
    Module._resolveFilename = function (request, ...args) {
        if (request === "./firebase") {
            try { return origResolve.call(this, MOCK, ...args); } catch { /* fall through */ }
        }
        return origResolve.call(this, request, ...args);
    };
    try {
        delete require.cache[require.resolve(DAO)];
        return require(DAO);
    } finally {
        Module._resolveFilename = origResolve;
        try { fs.unlinkSync(MOCK); } catch { /* ignore */ }
    }
}

const ROWS = {
    "100000001": { Id_user: "100000001", email: "Ahmed@Example.com", S_user: "@ahmed", F_user: "Ahmed" },
    "100000002": { Id_user: "100000002", email: "sara@example.com", S_user: "@sara", F_user: "Sara" },
};

(async () => {
    console.log("findbyEmail — indexed path:");

    await t("returns the matching profile from the indexed query", async () => {
        const dao = loadDao({ rows: ROWS, queryThrows: null });
        const u = await dao.findbyEmail("sara@example.com");
        assert.ok(u && u.Id_user === "100000002");
    });

    await t("returns false (not undefined) when the email is unknown", async () => {
        const dao = loadDao({ rows: ROWS, queryThrows: null });
        const u = await dao.findbyEmail("nobody@example.com");
        assert.strictEqual(u, false);
    });

    await t("no implicit global is created (legacy `userData =` bug removed)", async () => {
        const dao = loadDao({ rows: ROWS, queryThrows: null });
        await dao.findbyEmail("sara@example.com");
        assert.strictEqual(typeof global.userData, "undefined", "must not leak a global");
    });

    console.log("findbyEmail — fallback when the query is rejected:");

    await t("PERMISSION_DENIED on the query → falls back to the scan and still finds the user", async () => {
        const dao = loadDao({ rows: ROWS, queryThrows: { message: "Permission denied", code: "PERMISSION_DENIED" } });
        const u = await dao.findbyEmail("sara@example.com");
        assert.ok(u && u.Id_user === "100000002", "scan must resolve the user");
    });

    await t("missing .indexOn (\"Index not defined\") → scan still finds the user", async () => {
        const dao = loadDao({ rows: ROWS, queryThrows: { message: "Index not defined, add .indexOn", code: "INVALID_ARGUMENT" } });
        const u = await dao.findbyEmail("sara@example.com");
        assert.ok(u && u.Id_user === "100000002");
    });

    await t("fallback matches case-insensitively (existing mixed-case rows)", async () => {
        const dao = loadDao({ rows: ROWS, queryThrows: { message: "Permission denied", code: "PERMISSION_DENIED" } });
        const u = await dao.findbyEmail("  AHMED@example.COM  ");
        assert.ok(u && u.Id_user === "100000001", "trim + lowercase must match the stored row");
    });

    await t("fallback returns false for an unknown email (no false positive)", async () => {
        const dao = loadDao({ rows: ROWS, queryThrows: { message: "Permission denied", code: "PERMISSION_DENIED" } });
        const u = await dao.findbyEmail("nobody@example.com");
        assert.strictEqual(u, false);
    });

    await t("a genuine read failure still propagates (503 path preserved, not hidden)", async () => {
        const DENY = { message: "Permission denied", code: "PERMISSION_DENIED" };
        // deny BOTH the query and the scan
        const store = { "user_data/Profile": ROWS };
        const fake = {
            db: {}, ref: (_db, p) => ({ path: p }),
            get: async () => { const e = new Error(DENY.message); e.code = DENY.code; throw e; },
            set: async () => { }, update: async () => { },
            query: (r, ...ops) => {
                const q = { ...r, __query: true };
                for (const op of ops) {
                    if (op.__op === "orderByChild") q.__child = op.c;
                    if (op.__op === "equalTo") q.__value = op.v;
                }
                return q;
            },
            orderByChild: (c) => ({ __op: "orderByChild", c }),
            equalTo: (v) => ({ __op: "equalTo", v }),
            runTransaction: async () => ({ committed: false }),
        };
        const MOCK = path.join(__dirname, "..", "datastore", "_mock_fb_email_test2.js");
        fs.writeFileSync(MOCK, "module.exports = global.__mockFbEmail2;");
        global.__mockFbEmail2 = fake;
        const origResolve = Module._resolveFilename;
        Module._resolveFilename = function (request, ...args) {
            if (request === "./firebase") {
                try { return origResolve.call(this, MOCK, ...args); } catch { /* fall through */ }
            }
            return origResolve.call(this, request, ...args);
        };
        let dao;
        try {
            // Drop the whole cached chain (DAO + any cached firebase mock) so
            // this case cannot inherit the previous case's resolved module.
            for (const k of Object.keys(require.cache)) {
                if (k.includes("signin_signupDao_firebase") || k.includes("_mock_fb_email")) delete require.cache[k];
            }
            dao = require(DAO);
        } finally {
            Module._resolveFilename = origResolve;
            try { fs.unlinkSync(MOCK); } catch { /* ignore */ }
        }
        let threw = null;
        try {
            await dao.findbyEmail("sara@example.com");
        } catch (e) {
            threw = e;
        }
        assert.ok(threw, "must throw when both the query and the scan are denied");
        assert.strictEqual(threw.code, "PERMISSION_DENIED");
        void store;
    });

    console.log("Contract checks:");
    await t("findbyEmail is still exported (no API change)", () => {
        assert.ok(src.includes("findbyEmail,"));
        assert.ok(src.includes("function scanProfileByEmail"));
    });
    await t("lookup normalizes email with trim + lowercase", () => {
        assert.ok(src.includes('.trim().toLowerCase()'));
    });

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(1); });
