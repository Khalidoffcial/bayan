/* Probe: which credential does ADC actually resolve to on this machine? */
(async () => {
    try {
        const admin = require("firebase-admin");
        const credential = admin.applicationDefault();
        const adminAuth = require("firebase-admin/auth");
        const app = admin.initializeApp({ credential, projectId: "chatweb-2e06a" }, "adc-probe");
        const auth = adminAuth.getAuth(app);
        // Listing 1 user proves the credential works WITHOUT dumping secrets.
        const list = await auth.listUsers(1);
        console.log("ADC OK — project:", app.options.credential.projectId || "(implicit)", "| users accessible:", list.users.length >= 0);
        await app.delete();
    } catch (e) {
        console.log("ADC FAILED:", e.code || e.message);
    }) ();
