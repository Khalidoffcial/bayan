/**
 * Interests popup — OK button flow.
 * Run: node tests/interestsPopup.test.js
 *
 * Regression for: "clicking OK does nothing — the popup never closes".
 * Root cause was listener/emit ordering plus a silent `!user.id` bail; the
 * save helper is extracted and exercised against a fake socket that mirrors
 * the REAL server contract (ack is a `result` EVENT, not an emit callback).
 */
process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-secret";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

let pass = 0, fail = 0;
const t = async (name, fn) => {
    try { await fn(); pass++; console.log("  \u2713 " + name); }
    catch (e) { fail++; console.log("  \u2717 " + name + " — " + e.message); }
};

const FE = path.join(__dirname, "..", "..", "..", "bayan", "src");
const hookSrc = fs.readFileSync(path.join(FE, "hooks", "useInterests.js"), "utf8");
const modalSrc = fs.readFileSync(path.join(FE, "components", "common", "InterestsModal.jsx"), "utf8");
const serverSrc = fs.readFileSync(path.join(__dirname, "..", "mainServer.js"), "utf8");

/** Evaluate saveInterests() from the real hook source against a fake socket. */
function loadSaveInterests() {
    const start = hookSrc.indexOf("export function saveInterests(");
    assert.ok(start > 0, "saveInterests must exist");
    // Slice to the next top-level export — that boundary is reliable, unlike
    // brace counting when braces appear inside strings/template literals.
    const defIdx = hookSrc.indexOf("export default", start);
    let end = defIdx > start ? defIdx : hookSrc.length;
    let body = hookSrc.substring(start, end)
        .replace("export function saveInterests(", "function saveInterests(")
        .trimEnd();
    // Drop any trailing fragment that is not the function's closing brace.
    while (body && body[body.length - 1] !== "}") body = body.slice(0, -1).trimEnd();
    const wrapped = "(function(){ " + body + "\nreturn saveInterests; })()";
    const ctx = vm.createContext({ Promise, setTimeout, clearTimeout, Error, console });
    return vm.runInContext(wrapped, ctx);
}

/** Fake socket with the server's real ack semantics. */
function makeSocket({ connected = true, reply = { status: "ok" }, delayMs = 5 } = {}) {
    const listeners = new Map();
    const emitted = [];
    const sock = {
        connected,
        emitted,
        __connectHandlers: [],
        listenerCount: (ev) => (listeners.get(ev) || []).length,
        on(ev, fn) {
            if (ev === "connect") sock.__connectHandlers.push(fn);
            const l = listeners.get(ev) || []; l.push(fn); listeners.set(ev, l);
        },
        off(ev, fn) {
            if (ev === "connect") sock.__connectHandlers = sock.__connectHandlers.filter((f) => f !== fn);
            const l = (listeners.get(ev) || []).filter((f) => f !== fn);
            listeners.set(ev, l);
        },
        emit(ev, _id, payload) {
            emitted.push({ ev, payload, listenersAtEmit: (listeners.get("result") || []).length });
            if (ev === "setInterests") {
                setTimeout(() => {
                    for (const fn of (listeners.get("result") || [])) fn(reply);
                }, delayMs);
            }
        },
    };
    return sock;
}

(async () => {
    const saveInterests = loadSaveInterests();

    console.log("OK with valid selections:");
    await t("saves and resolves when the server acks {status:'ok'}", async () => {
        const socket = makeSocket();
        const r = await saveInterests(socket, { articles: ["Religious"], novels: [] });
        assert.strictEqual(r.status, "ok");
        assert.deepStrictEqual(socket.emitted[0].payload, { articles: ["Religious"], novels: [] });
    });

    await t("the listener EXISTS when the ack can arrive (original bug)", async () => {
        const socket = makeSocket();
        await saveInterests(socket, { articles: ["Social"], novels: [] });
        assert.strictEqual(socket.emitted[0].listenersAtEmit, 1,
            "fixed version subscribes BEFORE emitting; the buggy one was 0");
    });

    await t("listener is removed after the save (no stale ack can close a reopened modal)", async () => {
        const socket = makeSocket();
        await saveInterests(socket, { articles: ["Social"], novels: [] });
        assert.strictEqual(socket.listenerCount("result"), 0);
    });

    console.log("\nFailure paths keep the caller able to retry:");
    await t("server error ack → rejects (modal stays open)", async () => {
        const socket = makeSocket({ reply: { status: "error", message: "Failed to update interests" } });
        await assert.rejects(() => saveInterests(socket, { articles: ["X"], novels: [] }), /Failed to update/);
        assert.strictEqual(socket.listenerCount("result"), 0, "must clean up on failure too");
    });

    await t("disconnected socket → waits, then rejects SOCKET_NOT_CONNECTED", async () => {
        const socket = makeSocket({ connected: false });
        await assert.rejects(
            () => saveInterests(socket, { articles: ["X"], novels: [] }, { connectWaitMs: 40 }),
            /SOCKET_NOT_CONNECTED/
        );
        assert.strictEqual(socket.emitted.length, 0, "must not emit on a dead socket");
    });

    await t("socket that connects shortly after the click still saves (no instant failure)", async () => {
        const socket = makeSocket({ connected: false });
        setTimeout(() => {
            socket.connected = true;
            for (const fn of (socket.__connectHandlers || [])) fn();
        }, 20);
        const r = await saveInterests(socket, { articles: ["A"] }, { connectWaitMs: 2000 });
        assert.strictEqual(r.status, "ok");
    });

    await t("server \"Authentication required\" ack rejects with that message (modal shows the auth hint)", async () => {
        const socket = makeSocket({ reply: { status: "error", message: "Authentication required" } });
        await assert.rejects(() => saveInterests(socket, { articles: ["X"] }), /Authentication required/);
    });

    await t("no ack within the timeout → rejects TIMEOUT (never hangs forever)", async () => {
        const socket = makeSocket({ delayMs: 100000 });
        await assert.rejects(() => saveInterests(socket, { articles: ["X"] }, { timeoutMs: 40 }), /TIMEOUT/);
    });

    await t("retry after a failure succeeds (listener state is clean)", async () => {
        // 1st attempt fails, 2nd succeeds on a FRESH socket — mirrors what the
        // client does when it keeps the modal open and the user presses OK again.
        const failing = makeSocket({ reply: { status: "error", message: "nope" } });
        await assert.rejects(() => saveInterests(failing, { articles: ["A"] }), /nope/);
        const retry = makeSocket({ reply: { status: "ok" } });
        const r = await saveInterests(retry, { articles: ["A"] });
        assert.strictEqual(r.status, "ok");
        assert.strictEqual(retry.listenerCount("result"), 0);
    });

    await t("double save on one socket does not double-resolve", async () => {
        const socket = makeSocket();
        const [a, b] = await Promise.all([
            saveInterests(socket, { articles: ["A"] }),
            saveInterests(socket, { articles: ["B"] }),
        ]);
        assert.strictEqual(a.status, "ok");
        assert.strictEqual(b.status, "ok");
        assert.strictEqual(socket.listenerCount("result"), 0);
    });

    console.log("\nServer contract (unchanged):");
    await t("setInterests derives identity from the handshake, ignores the id param", () => {
        const i = serverSrc.indexOf('socket.on("setInterests"');
        const block = serverSrc.slice(i, i + 900);
        assert.ok(block.includes("socket.userId"), "must use socket.userId");
        // The legacy positional param is kept for wire compatibility but must
        // never be dereferenced (that was the spoofing hole).
        assert.ok(!/idUser\s*[.\[]/.test(block), "the client-supplied id must not be read");
        assert.ok(!/updateUserToInsertInteresting\(\s*idUser/.test(block), "write must use socket.userId");
    });
    await t("empty interests are rejected server-side (validation preserved)", () => {
        const i = serverSrc.indexOf("function sanitizeInterests");
        const block = serverSrc.slice(i, i + 700);
        assert.ok(block.includes('return out.articles || out.novels ? out : null'));
    });

    await t("the socket handshake carries the session token (root cause of 'Authentication required')", () => {
        const socketSrc = fs.readFileSync(path.join(FE, "hooks", "useSocket.js"), "utf8");
        assert.ok(/auth:\s*\(cb\)\s*=>/.test(socketSrc), "io() must pass an auth callback");
        assert.ok(socketSrc.includes("cb(token ? { token } : {})"), "the token must be sent in the handshake");
        assert.ok(socketSrc.includes("cookie('get')"), "token source must be the shared session resolver");
    });
    await t("a token change triggers a re-handshake (login/logout mid-session)", () => {
        const socketSrc = fs.readFileSync(path.join(FE, "hooks", "useSocket.js"), "utf8");
        assert.ok(socketSrc.includes("syncToken"), "token sync helper missing");
        assert.ok(socketSrc.includes("disconnect().connect()"), "must re-handshake on token change");
    });

    console.log("\nModal wiring:");
    await t("OK never submits a form (no <form>, type=button on every control)", () => {
        // Strip comments first: the explanatory text mentions "<form".
        const code = modalSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        assert.ok(!/<form[\s>]/i.test(code), "modal must not render a form element");
        const buttons = code.match(/<button[^>]*>/g) || [];
        assert.ok(buttons.length >= 2, "expected the option + submit buttons");
        assert.ok(buttons.every((b) => b.includes('type="button"')), "every button is type=button");
    });
    await t("modal closes ONLY after a successful save", () => {
        const body = modalSrc.slice(modalSrc.indexOf("const handleSubmit"));
        const saveIdx = body.indexOf("await saveInterests(");
        // close is invoked through a ref to keep the callback stable, so match
        // either form — what matters is that it comes AFTER the awaited save.
        const closeIdx = Math.min(
            ...["closeRef.current()", "close()"]
                .map((s) => body.indexOf(s))
                .filter((i) => i > 0)
        );
        assert.ok(saveIdx > 0, "the awaited save must be present");
        assert.ok(Number.isFinite(closeIdx) && closeIdx > saveIdx, "close must come after the awaited save");
    });
    await t("no silent bail on a not-yet-hydrated user", () => {
        const code = modalSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        assert.ok(!/if \(!user\?\.id\)\s*return;/.test(code), "the old early-return must be gone");
    });
    await t("double-submit is blocked by a ref guard + disabled state", () => {
        assert.ok(modalSrc.includes("submittingRef.current"));
        assert.ok(modalSrc.includes("disabled={saving}"));
    });
    await t("validation message shown when nothing is selected", () => {
        assert.ok(modalSrc.includes('setShowValidation(true)'));
        assert.ok(modalSrc.includes('t("interests.pickOne")'));
    });
    await t("success is announced and cached after saving", () => {
        assert.ok(modalSrc.includes("announceInterestsChanged("));
        assert.ok(modalSrc.includes('t("interests.saved")'));
    });

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(1); });
