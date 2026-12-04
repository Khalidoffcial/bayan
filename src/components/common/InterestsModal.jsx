import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSocket from "../../hooks/useSocket";
import useAuth from "../../hooks/useAuth";
import {
  hasAnyInterest,
  readCachedInterests,
  saveInterests,
  announceInterestsChanged,
} from "../../hooks/useInterests";
import { CATEGORIES } from "../../constants/categories";
import { useTranslation } from "../../i18n/useTranslation";
import "./styles/interestsModal.css";

/**
 * Choose Your Interests — modal.
 *
 * Why it previously did nothing on OK:
 *   1. `socketRef.current?.on("result", …)` was attached AFTER emitting, so the
 *      server's ack could arrive before the listener existed → the modal never
 *      closed and never reported a failure.
 *   2. The listener was never removed, so a later ack (from any socket event)
 *      could close a reopened modal, and a failed saves left a stale listener
 *      that resolved nothing.
 *   3. `if (!user?.id) return;` silently bailed when `useAuth()` had not yet
 *      read `localStorage.me` (it hydrates in an effect) — another "nothing
 *      happens" path.
 *   4. Interactivity depended on a socket that may be disconnected — no REST
 *      fallback, no error message, no loading state.
 *
 * Now: save → await the server ack → update state/cache → close. Any failure
 * keeps the modal open with the user's selections intact and a retry path.
 */
export default function InterestsPopup({ open, onClose }) {
  const { user } = useAuth();
  const socketRef = useSocket();
  const [showModal, setShowModal] = useState(false);
  const [selected, setSelected] = useState(() => readCachedInterests() || { articles: [], novels: [] });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [showValidation, setShowValidation] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const submittingRef = useRef(false); // survives re-renders → blocks double click
  const { t } = useTranslation();

  const isControlled = typeof open === "boolean";

  // Open automatically for a signed-in user with no saved interests yet —
  // unless the host controls visibility explicitly.
  useEffect(() => {
    if (isControlled) {
      setShowModal(open);
      return;
    }
    if (!user) return;
    if (!hasAnyInterest(readCachedInterests())) setShowModal(true);
  }, [user, isControlled, open]);

  // Keep the latest open state for the ack handler without re-binding listeners.
  const isOpenRef = useRef(showModal);
  useEffect(() => {
    isOpenRef.current = showModal;
  }, [showModal]);

  const close = useCallback(() => {
    setShowModal(false);
    setError("");
    setShowValidation(false);
    if (typeof onClose === "function") onClose();
  }, [onClose]);

  const toggleSelection = useCallback((type, value) => {
    setShowValidation(false);
    setSelected((prev) => {
      const exists = prev[type].includes(value);
      return {
        ...prev,
        [type]: exists ? prev[type].filter((v) => v !== value) : [...prev[type], value],
      };
    });
  }, []);

  const totalSelected = selected.articles.length + selected.novels.length;

  // Defined before handleSubmit so the dependency can be listed; the ref keeps
  // the callback identity stable while still seeing the latest `close`.
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  }, [close]);

  const handleSubmit = useCallback(async () => {
    if (submittingRef.current) return; // double-click / Enter spam guard
    setError("");

    if (!hasAnyInterest(selected)) {
      setShowValidation(true);
      return; // keep the modal open
    }

    submittingRef.current = true;
    setSaving(true);
    try {
      // The server derives the user id from the verified handshake; the first
      // argument is ignored by design.
      await saveInterests(socketRef.current, {
        articles: selected.articles,
        novels: selected.novels,
      });
      announceInterestsChanged({ articles: selected.articles, novels: selected.novels });
      setSavedFlash(true);
      closeRef.current(); // only after the server confirmed persistence
    } catch (err) {
      // Preserve selections, keep the modal open, allow retry.
      const code = err && err.message;
      if (code === "SOCKET_NOT_CONNECTED") setError(t("interests.errOffline"));
      else if (code === "Authentication required" || code === "AUTH_REQUIRED") setError(t("interests.errAuth"));
      else setError(t("interests.errSave"));
      console.error("setInterests failed:", code);
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  }, [selected, socketRef, t]);

  // Clear the success flash shortly after showing it.
  useEffect(() => {
    if (!savedFlash) return undefined;
    const id = setTimeout(() => setSavedFlash(false), 3000);
    return () => clearTimeout(id);
  }, [savedFlash]);

  // Escape closes; the modal is an overlay dialog.
  useEffect(() => {
    if (!showModal) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape" && !saving) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showModal, saving, close]);

  const sections = useMemo(
    () => [
      { type: "articles", label: t("interests.articles"), items: CATEGORIES.articles },
      { type: "novels", label: t("interests.novels"), items: CATEGORIES.novels },
    ],
    [t]
  );

  if (savedFlash && !showModal) {
    return (
      <div className="interests-toast" role="status" aria-live="polite">
        {t("interests.saved")}
      </div>
    );
  }

  if (!showModal) return null;

  return (
    <div className="popup-overlay" onClick={(e) => { if (e.target === e.currentTarget && !saving) close(); }}>
      <div
        className="popup-container"
        role="dialog"
        aria-modal="true"
        aria-labelledby="interests-title"
        // Not a <form>: nothing here may submit a parent form.
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="popup-title" id="interests-title">{t("interests.title")}</h2>
        <p className="popup-count">{t("interests.selectedCount").replace("{n}", String(totalSelected))}</p>

        {sections.map(({ type, label, items }) => (
          <div className="popup-section" key={type}>
            <h3>{label}</h3>
            <div className="popup-options">
              {items.map((item) => {
                const active = selected[type].includes(item);
                return (
                  <button
                    key={`${type}:${item}`}
                    type="button"
                    aria-pressed={active}
                    className={`option-btn ${active ? "active" : ""}`}
                    onClick={() => toggleSelection(type, item)}
                    disabled={saving}
                  >
                    {item}
                  </button>
                );
              })}
            </div>
          </div>
        ))}

        {showValidation && (
          <p className="popup-error" role="alert">{t("interests.pickOne")}</p>
        )}
        {error && (
          <p className="popup-error" role="alert">
            {error}{" "}
            <button type="button" className="popup-retry" onClick={handleSubmit} disabled={saving}>
              {t("common.retry")}
            </button>
          </p>
        )}

        <button
          type="button"
          className="popup-submit"
          onClick={handleSubmit}
          disabled={saving}
          aria-busy={saving}
        >
          {saving ? t("interests.saving") : t("common.ok")}
        </button>
      </div>
    </div>
  );
}
