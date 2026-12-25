import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { CloudUpload, Play, Sparkles, Zap } from "lucide-react";
import { detectPlatform, playUrlFor } from "../lib/platform";

// Get-the-app popup — the site's job is to move visitors into the Play Store,
// so this shows once per session right after the privacy popup is out of the
// way. Skipped on share/invite pages (they have their own open-in-app CTAs),
// on /download (it *is* the store pitch), and on iOS (nothing to install yet).
const SEEN_KEY = "bytebox.appPromo";
const CONSENT_KEY = "bytebox.consent";

const ACCENT = "#2563EB";
const CARD = "#ffffff";
const TEXT = "#0f172a";
const TEXT_MUTED = "#64748b";
const ICON_TILE = "#eff4ff";

const rows = [
  { icon: <CloudUpload size={18} color={ACCENT} />, text: "1 TB free, photos and videos backed up automatically" },
  { icon: <Sparkles size={18} color={ACCENT} />, text: "Byte AI finds any file the moment you ask" },
  { icon: <Zap size={18} color={ACCENT} />, text: "Installs in seconds from Google Play" },
];

export function GetAppPopup() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  // Share/invite links have their own open-in-app flow; /download is the pitch.
  const suppressed = /^\/(s|c|g|store|r)\//.test(pathname) || pathname === "/download";

  useEffect(() => {
    if (suppressed || detectPlatform() === "ios") return;
    try {
      if (sessionStorage.getItem(SEEN_KEY)) return;
    } catch {
      return; // storage blocked — don't risk nagging on every navigation
    }

    let timer: number | undefined;
    const show = () => {
      timer = window.setTimeout(() => setOpen(true), 700);
    };

    // If consent was already given on a past visit, show now; otherwise wait
    // for ConsentPopup to finish so the two never stack.
    let consented = false;
    try {
      consented = !!localStorage.getItem(CONSENT_KEY);
    } catch {
      consented = true;
    }
    if (consented) {
      show();
      return () => clearTimeout(timer);
    }
    const onConsent = () => show();
    window.addEventListener("bytebox:consented", onConsent);
    return () => {
      window.removeEventListener("bytebox:consented", onConsent);
      clearTimeout(timer);
    };
  }, [suppressed]);

  function dismiss() {
    try {
      sessionStorage.setItem(SEEN_KEY, new Date().toISOString());
    } catch {
      // Ignore — worst case it shows again next page.
    }
    setOpen(false);
  }

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="getapp-title"
      className="bb-getapp-scrim"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 900, // below ConsentPopup (1000) so consent always wins
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        background: "rgba(10, 14, 22, 0.55)",
        backdropFilter: "blur(2px)",
        padding: 16,
      }}
    >
      <div
        style={{
          width: 420,
          maxWidth: "100%",
          background: CARD,
          color: TEXT,
          borderRadius: 22,
          padding: "26px 24px 20px",
          boxShadow: "0 24px 60px rgba(10, 14, 22, 0.35)",
          animation: "bb-getapp-in 220ms ease-out",
        }}
      >
        <style>{`
          @keyframes bb-getapp-in {
            from { opacity: 0; transform: translateY(14px); }
            to   { opacity: 1; transform: translateY(0); }
          }
          @media (min-width: 560px) {
            .bb-getapp-scrim { align-items: center !important; }
          }
        `}</style>

        <div
          style={{
            width: 58,
            height: 58,
            borderRadius: 18,
            background: ACCENT,
            display: "grid",
            placeItems: "center",
            margin: "0 auto 16px",
            boxShadow: "0 8px 20px rgba(37, 99, 235, 0.35)",
          }}
        >
          <Play size={28} color="#fff" fill="#fff" />
        </div>

        <h2
          id="getapp-title"
          style={{ fontSize: 21, fontWeight: 600, textAlign: "center", margin: "0 0 6px", letterSpacing: "-0.01em" }}
        >
          ByteBox is on Google Play
        </h2>
        <p style={{ fontSize: 14, color: TEXT_MUTED, textAlign: "center", margin: "0 0 18px", lineHeight: 1.5 }}>
          Everything here works better in the app.
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 20 }}>
          {rows.map((r) => (
            <div key={r.text} style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span
                style={{
                  width: 36,
                  height: 36,
                  flex: "0 0 auto",
                  borderRadius: 11,
                  background: ICON_TILE,
                  display: "grid",
                  placeItems: "center",
                }}
              >
                {r.icon}
              </span>
              <span style={{ fontSize: 14, fontWeight: 500, lineHeight: 1.35 }}>{r.text}</span>
            </div>
          ))}
        </div>

        <a
          href={playUrlFor()}
          onClick={dismiss}
          style={{
            display: "block",
            width: "100%",
            padding: "14px",
            fontSize: 15.5,
            fontWeight: 600,
            textAlign: "center",
            color: "#fff",
            background: ACCENT,
            border: "none",
            borderRadius: 14,
            cursor: "pointer",
            textDecoration: "none",
            boxSizing: "border-box",
          }}
        >
          Get it on Google Play
        </a>

        <button
          onClick={dismiss}
          style={{
            width: "100%",
            marginTop: 8,
            padding: "10px",
            fontSize: 13.5,
            fontWeight: 500,
            color: TEXT_MUTED,
            background: "transparent",
            border: "none",
            cursor: "pointer",
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}
