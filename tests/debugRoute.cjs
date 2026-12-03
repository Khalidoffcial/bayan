// Debug harness: runs the extracted /signup handler against an in-memory store.
const fs = require("fs");
const vm = require("vm");
const src = fs.readFileSync("mainServer.js", "utf8");
const marker = 'app.post("/signup"';
const start = src.indexOf(marker);
const end = src.indexOf('app.post("/username/available"');
const block = src.substring(start, end);
const cbStart = block.indexOf(", async(req, res)");
let depth = 0, cut = -1;
for (let i = cbStart; i < block.length; i++) {
    const c = block[i];
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0 && block.slice(i, i + 3) === "});") { cut = i; break; } }
}
const body = block.substring(cbStart + 2, cut + 1).replace(/}\);\s*$/, "}");

const users = new Map();
const emailIndex = new Map();
const reserved = new Map();
const sb = {
    jwt: require("jsonwebtoken"), bcrypt: require("bcrypt"),
    console: { log(a) { console.log("log:", a); }, warn() { }, error(a, b) { console.log("ERR:", a, b); } },
    process: { env: { ACCESS_TOKEN_SECRET: "s" } },
    sign: {
        async findbyEmail(e) { return emailIndex.get(e) || false; },
        async getUserSettings(id) { return (users.get(id) || {}).settings || null; },
        async logup_user_Insert(first, second, email, uid, id_user, password) {
            const p = { Id_user: id_user, F_user: first, S_user: second, email, uid, psw: "h", Bio: "", followers: {}, following: {}, IdPoster: {}, settings: null };
            users.set(id_user, p); emailIndex.set(email, p); return p;
        },
    },
    usernameService: {
        normalizeUsername(raw) { return raw && raw.trim().length >= 3 ? { ok: true, key: raw.trim().toLowerCase() } : { ok: false, error: "bad" }; },
        displayUsername: (k) => "@" + k,
        async reserveUsername(key, uid) {
            if (reserved.has(key)) return { reserved: reserved.get(key) === uid, owner: reserved.get(key) };
            reserved.set(key, uid); return { reserved: true, owner: uid };
        },
        async rollbackReservation(key, uid) { if (reserved.get(key) === uid) reserved.delete(key); },
    },
    tokenPayloadFromUser: (u) => ({ id: u.Id_user, name: u.F_user, username: u.S_user }),
    buildUserData: (u) => ({ id: u.Id_user, name: u.F_user, username: u.S_user }),
    isDbAccessError: () => false,
    EMAIL_RE: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    Promise, Date, JSON, Object, String, Math, Error, Number, Boolean, Array,
    generateUniqueId: () => String(Math.floor(Math.random() * 999999999)).padStart(9, "1"),
    generateToken: (p) => require("jsonwebtoken").sign(p, "s"),
};
const f = vm.runInContext("(" + body + ")", vm.createContext(sb));
const res = { statusCode: 0, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } };
f({ body: { fullName: "Test User", username: "testuser", email: "t1@bayan.test", password: "SecretPass1" }, headers: {} }, res)
    .then(() => console.log("res:", res.statusCode, JSON.stringify(res.body)));
