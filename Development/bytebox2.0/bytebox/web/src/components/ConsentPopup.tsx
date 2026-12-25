import { useEffect, useState } from "react";
import { Ban, LockKeyhole, ShieldCheck } from "lucide-react";

// Privacy consent popup — mirrors the mobile app's consent screen so the funnel
// feels like one product. Light card, one blue accent, dark text. Shown once per
// browser; the gate lives in localStorage so it never nags a returning visitor.
const CONSENT_KEY = "bytebox.consent";

// The mobile app's light palette, kept self-contained so the card reads the same
// even though the surrounding site is still dark-themed.
const ACCENT = "#2563EB";
const CARD = "#ffffff";
const TEXT = "#0f172a";
const TEXT_MUTED = "#64748b";
const ICON_TILE = "#eff4ff";

const rows = [
  {
    icon: <ShieldCheck size={18} color={ACCENT} />,
    text: "End-to-end encrypted, never sold or leaked",
  },
  {
    icon: <LockKeyhole size={18} color={ACCENT} />,
    text: "We only access what you choose to upload",
  },
  {
    icon: <Ban size={18} color={ACCENT} />,
    text: "No third-party ads or trackers, full stop",
  },
];

export function ConsentPopup() {
  // Start hidden so the very first paint (and any SSR/build prerender) renders
  // nothing. We only decide to show after reading localStorage in the browser.
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (!window.localStorage.getItem(CONSENT_KEY)) setOpen(true);
    } catch {
      // Private mode / storage blocked — show it, just don't crash.
      setOpen(true);
    }
  }, []);

  function agree() {
    try {
      window.localStorage.setItem(CONSENT_KEY, new Date().toISOString());
    } catch {
      // Ignore — worst case it asks again next visit.
    }
    setOpen(false);
    // Let queued UI (e.g. the get-the-app popup) know consent is out of the way.
    window.dispatchEvent(new Event("bytebox:consented"));
  }

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-title"
      className="bb-consent-scrim"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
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
          animation: "bb-consent-in 220ms ease-out",
        }}
      >
        <style>{`
          @keyframes bb-consent-in {
            from { opacity: 0; transform: translateY(14px); }
            to   { opacity: 1; transform: translateY(0); }
          }
          @media (min-width: 560px) {
            .bb-consent-scrim { align-items: center !important; }
          }
        `}</style>

        {/* Blue cloud/lock badge */}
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
          <LockKeyhole size={28} color="#fff" />
        </div>

        <h2
          id="consent-title"
          style={{ fontSize: 21, fontWeight: 600, textAlign: "center", margin: "0 0 6px", letterSpacing: "-0.01em" }}
        >
          Your files, kept private
        </h2>
        <p style={{ fontSize: 14, color: TEXT_MUTED, textAlign: "center", margin: "0 0 18px", lineHeight: 1.5 }}>
          A quick word on how ByteBox treats your stuff before you dive in.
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

        <button
          onClick={agree}
          style={{
            width: "100%",
            padding: "14px",
            fontSize: 15.5,
            fontWeight: 600,
            color: "#fff",
            background: ACCENT,
            border: "none",
            borderRadius: 14,
            cursor: "pointer",
          }}
        >
          Agree & Continue
        </button>

        <button
          onClick={agree}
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
          Maybe later
        </button>

        <p style={{ fontSize: 12, color: TEXT_MUTED, textAlign: "center", margin: "12px 0 0", lineHeight: 1.5 }}>
          By continuing you agree to our{" "}
          <a href="/legal/terms" style={{ color: ACCENT, textDecoration: "none", fontWeight: 500 }}>
            Terms
          </a>{" "}
          and{" "}
          <a href="/legal/privacy" style={{ color: ACCENT, textDecoration: "none", fontWeight: 500 }}>
            Privacy Policy
          </a>
          .
        </p>
      </div>
    </div>
  );
}
