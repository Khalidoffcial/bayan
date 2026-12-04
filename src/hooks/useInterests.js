import { useCallback, useEffect, useState } from "react";
import { API_ENDPOINTS } from "../constants/apiEndpoints";

/**
 * The authenticated user's interests, read from the profile (/auth) and saved
 * through the existing Socket.IO `setInterests` channel.
 *
 * Persistence model (unchanged on the server):
 *   user_data/Profile/<uid>/interesting = { articles: [...], novels: [...] }
 * Written by socket `setInterests` → DaoForDbUser.updateUserToInsertInteresting,
 * which caches the profile, so the feed picks the new selection up immediately.
 */
export const INTERESTS_STORAGE_KEY = "userInterests";
export const INTERESTS_CHANGED_EVENT = "bayan:interests-changed";

const EMPTY = { articles: [], novels: [] };

export function readInterestsFromProfile(profile) {
  if (!profile || typeof profile !== "object") return EMPTY;
  const interesting = profile.interesting || profile.interests || null;
  if (!interesting || typeof interesting !== "object") return EMPTY;
  return {
    articles: Array.isArray(interesting.articles) ? interesting.articles : [],
    novels: Array.isArray(interesting.novels) ? interesting.novels : [],
  };
}

/** localStorage mirror — used only as an instant-paint hint, never as truth. */
export function readCachedInterests() {
  try {
    const raw = localStorage.getItem(INTERESTS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed) return null;
    return {
      articles: Array.isArray(parsed.articles) ? parsed.articles : [],
      novels: Array.isArray(parsed.novels) ? parsed.novels : [],
    };
  } catch {
    return null;
  }
}

export function hasAnyInterest(interests) {
  return Boolean(interests && ((interests.articles || []).length || (interests.novels || []).length));
}

/** Notify the rest of the app (feed) that interests changed. */
export function announceInterestsChanged(interests) {
  try {
    localStorage.setItem(INTERESTS_STORAGE_KEY, JSON.stringify(interests));
  } catch {
    /* storage full — the server value is authoritative anyway */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(INTERESTS_CHANGED_EVENT, { detail: interests }));
  }
}

/**
 * Resolves the authoritative interests from the server, falling back to the
 * cache when the profile cannot be read.
 */
export function useInterests() {
  const [interests, setInterests] = useState(() => readCachedInterests() || EMPTY);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    try {
      const res = await fetch(API_ENDPOINTS.AUTH, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token") || ""}` },
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data?.userData) return null;
      const fromProfile = readInterestsFromProfile(data.userData);
      setInterests(fromProfile);
      // keep the cache in step with the server
      announceInterestsChanged(fromProfile);
      return fromProfile;
    } catch {
      return null;
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return { interests, setInterests, loaded, reload };
}

/**
 * Save interests over the EXISTING socket channel and resolve when the server
 * confirms. Throws on failure so callers can keep their UI open and retry.
 *
 * The ack is cleared before emitting: `setInterests` does not take an ack
 * callback, so the answer arrives as a `result` EVENT. Leaving the previous
 * listener attached would make later saves resolve against a stale ack.
 */
export function saveInterests(socket, payload, { timeoutMs = 12000, connectWaitMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!socket) {
      reject(new Error("SOCKET_NOT_CONNECTED"));
      return;
    }

    let settled = false;
    let timer = null;
    let connectTimer = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(connectTimer);
      socket.off("result", onAck);
      socket.off("connect", onConnect);
      fn(value);
    };
    const onAck = (v) => {
      if (v && v.status === "ok") finish(resolve, v);
      else finish(reject, new Error((v && v.message) || "SAVE_FAILED"));
    };
    const onConnect = () => send();

    const send = () => {
      socket.off("connect", onConnect);
      // Subscribe BEFORE emitting: the server answers with a `result` EVENT
      // (setInterests takes no ack callback), so emitting first loses the reply.
      socket.off("result", onAck);
      socket.on("result", onAck);
      // The identity comes from the verified handshake; the positional id is
      // kept only for wire compatibility and is ignored by the server.
      socket.emit("setInterests", undefined, payload);
      timer = setTimeout(() => finish(reject, new Error("TIMEOUT")), timeoutMs);
    };

    if (socket.connected) {
      send();
      return;
    }

    // Not connected yet (cold load / reconnect): wait briefly instead of
    // failing instantly — the socket usually comes up within a second.
    socket.on("connect", onConnect);
    connectTimer = setTimeout(() => finish(reject, new Error("SOCKET_NOT_CONNECTED")), connectWaitMs);
  });
}

export default useInterests;
