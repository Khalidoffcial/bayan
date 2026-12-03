import { initializeApp, getApps } from "firebase/app";
import { getStorage } from "firebase/storage";
import { getAuth, GoogleAuthProvider, signInWithPopup as fbSignInWithPopup } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyBWMBlurKyunm81JkOKNLFcQxAWtqXJWkg",
  authDomain: "chatweb-2e06a.firebaseapp.com",
  databaseURL: "https://chatweb-2e06a-default-rtdb.firebaseio.com",
  projectId: "chatweb-2e06a",
  storageBucket: "chatweb-2e06a.firebasestorage.app",
  messagingSenderId: "166944814017",
  appId: "1:166944814017:web:276cc29b64c7c68b4a3540",
  measurementId: "G-PLBHJ8PNR5"
};

const app = getApps().find(a => a.name === "[DEFAULT]") || initializeApp(firebaseConfig);

export const storage = getStorage(app);
export const auth = getAuth(app);

// Always show the Google account chooser. Without it a silently cached account
// can make the popup close itself immediately, which is what surfaces as the
// "Cross-Origin-Opener-Policy policy would block the window.close call" log.
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

/**
 * Sign in with the Google popup.
 *
 * COOP note (browser console: "Cross-Origin-Opener-Policy policy would block
 * the window.close call"): the popup is opened by the browser from a user
 * gesture, so it is not gated by our site's headers. The message appears when
 * the Firebase SDK briefly tries to communicate with a popup it can no longer
 * reach (previously-cleared session, blocked popup, or a popup closed by the
 * user). It is a warning-level log, not an auth failure — the surrounding
 * try/catch still resolves the real outcome (session or coded error). We keep
 * the popup flow as-is rather than switching to redirect, which would add a
 * full page navigation and lose the user's signup form state.
 * `prompt: select_account` (see googleProvider) makes the flow deterministic.
 */
export const signInWithPopup = (authInstance, provider) => fbSignInWithPopup(authInstance, provider);
