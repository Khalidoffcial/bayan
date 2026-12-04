import { useState, useEffect, useRef } from "react";
import { API_BASE_URL } from "../../../constants/apiEndpoints";

/**
 * Live username availability — debounced, cancel-safe, network-aware.
 *
 * States returned by `status`:
 *   idle      — empty field (render nothing)
 *   invalid   — fails the SAME rules the server uses (render nothing; the
 *               signup submit shows the detailed rule)
 *   checking  — request in flight (gray)
 *   available — free (green)
 *   taken     — taken (red)
 *   error     — network/server failure (gray + retry, NEVER "available")
 *
 * Correctness notes:
 *  - Every request carries a monotonically increasing sequence number; a
 *    response whose seq !== latest is DISCARDED, so fast typing can never
 *    paint a stale result.
 *  - The previous request is aborted via AbortController on every keystroke.
 *  - Empty / obviously invalid input never reaches the network.
 */
const DEBOUNCE_MS = 450;
const REQUEST_TIMEOUT_MS = 8000;

// Mirrors backend username.service.js normalizeUsername(): trim → NFKC →
// strip harakat/tatweel → lowercase → no spaces → charset → length 3-30.
// Client-side pre-check is a UX filter only; the server is authoritative.
const ARABIC_DIACRITICS = /[\u064B-\u0652\u0670\u0640]/g;
const USERNAME_ALLOWED = /^[a-z0-9._\u0621-\u064A]+$/;

export function normalizeUsernameClient(raw) {
  if (typeof raw !== "string") return { ok: false, key: "" };
  let s = raw.trim().normalize("NFKC").replace(ARABIC_DIACRITICS, "").toLowerCase();
  s = s.replace(/\s+/g, "");
  if (!s || s.length < 3 || s.length > 30) return { ok: false, key: s };
  if (s === "." || s === "_" || s.includes("..") || s.includes("__")) return { ok: false, key: s };
  if (!USERNAME_ALLOWED.test(s)) return { ok: false, key: s };
  return { ok: true, key: s };
}

export function useUsernameAvailability(rawUsername) {
  const [status, setStatus] = useState("idle");
  const seqRef = useRef(0);
  const abortRef = useRef(null);
  const timerRef = useRef(null);

  useEffect(() => {
    const raw = typeof rawUsername === "string" ? rawUsername : "";

    // Cancel whatever was pending for the previous input.
    if (timerRef.current) clearTimeout(timerRef.current);
    if (abortRef.current) abortRef.current.abort();
    abortRef.current = null;

    if (!raw.trim()) {
      seqRef.current += 1;
      setStatus("idle");
      return undefined;
    }

    const norm = normalizeUsernameClient(raw);
    if (!norm.ok) {
      seqRef.current += 1;
      setStatus("invalid");
      return undefined;
    }

    setStatus("checking");
    const mySeq = ++seqRef.current;

    timerRef.current = setTimeout(async () => {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      abortRef.current = controller;
      const timeoutId = setTimeout(() => controller && controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const url = `${API_BASE_URL}/username/availability?username=${encodeURIComponent(norm.key)}`;
        const res = await fetch(url, { signal: controller ? controller.signal : undefined });
        if (mySeq !== seqRef.current) return; // stale — a newer keystroke won

        if (res.status === 400) {
          setStatus("invalid");
          return;
        }
        if (!res.ok) {
          setStatus("error");
          return;
        }
        const data = await res.json();
        if (mySeq !== seqRef.current) return;
        if (data.valid === false) setStatus("invalid");
        else if (data.available === true) setStatus("available");
        else if (data.available === false) setStatus("taken");
        else setStatus("error"); // available:null → unknown, never guess
      } catch (err) {
        if (mySeq !== seqRef.current) return;
        setStatus("error");
      } finally {
        clearTimeout(timeoutId);
      }
    }, DEBOUNCE_MS);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [rawUsername]);

  return status;
}
