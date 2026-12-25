import { useParams } from "react-router-dom";
import { Gift, Smartphone, Zap } from "lucide-react";
import { Footer, Logo } from "../components/Brand";
import { AndroidButton, IosButton } from "../components/DownloadButtons";
import { detectPlatform, openDeep } from "../lib/platform";

// The referral landing page: someone tapped byteboxapp.com/r/<CODE>.
//
// Its whole job is that the friend never types a code. Opening the app carries
// the code in the deep link; installing from here carries it in the Play
// install referrer (androidStoreUrl puts the deep path in utm_content), so the
// app applies it automatically on first launch either way.

const COIN_GOLD = "#d97706";
const AURORA = "linear-gradient(120deg, #8b5cf6 0%, #6366f1 34%, #22d3ee 72%, #2dd4bf 100%)";

// Kept in step with ads_config.referral_coins_invitee (server truth). Copy
// only — the actual grant is server-side at signup.
const WELCOME_COINS = 50;

export function Invited() {
  const { code = "" } = useParams();
  const platform = detectPlatform();
  const clean = code.trim().toUpperCase().slice(0, 32);
  const open = () => openDeep(`r/${clean}`);

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "16px 22px", borderBottom: "1px solid var(--color-border)" }}>
        <div style={{ maxWidth: 1080, margin: "0 auto", display: "flex", alignItems: "center" }}>
          <Logo />
          <div style={{ flex: 1 }} />
          <a
            href="/download"
            style={{ fontSize: 13.5, fontWeight: 500, color: "var(--color-accent)", background: "var(--color-accent-soft)", padding: "8px 15px", borderRadius: 9, textDecoration: "none" }}
          >
            Get the app
          </a>
        </div>
      </div>

      <div style={{ flex: 1, display: "grid", placeItems: "center", padding: 22 }}>
        <div style={{ width: "100%", maxWidth: 460 }}>
          <div
            style={{
              background: "var(--color-surface)",
              border: "1px solid var(--color-border)",
              borderRadius: 18,
              overflow: "hidden",
            }}
          >
            {/* Gift hero */}
            <div style={{ background: AURORA, padding: "30px 22px 26px", textAlign: "center" }}>
              <div
                style={{
                  width: 66,
                  height: 66,
                  margin: "0 auto 14px",
                  borderRadius: "50%",
                  background: "rgba(255,255,255,0.2)",
                  border: "1px solid rgba(255,255,255,0.4)",
                  display: "grid",
                  placeItems: "center",
                }}
              >
                <Gift size={30} color="#fff" />
              </div>
              <div style={{ fontSize: 24, fontWeight: 700, color: "#fff" }}>
                You've been invited
              </div>
              <div style={{ fontSize: 14.5, color: "rgba(255,255,255,0.9)", marginTop: 6 }}>
                Join ByteBox and get {WELCOME_COINS} ByteCoins free
              </div>
            </div>

            <div style={{ padding: "20px 22px 24px" }}>
              {/* The code, shown as a claimed ticket rather than something to type */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "12px 14px",
                  borderRadius: 12,
                  background: "rgba(245, 158, 11, 0.10)",
                  border: "1px dashed rgba(245, 158, 11, 0.45)",
                }}
              >
                <span
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: "50%",
                    background: "linear-gradient(135deg, #fbbf24, #d97706)",
                    display: "grid",
                    placeItems: "center",
                    flexShrink: 0,
                  }}
                >
                  <Zap size={14} color="#fff" fill="#fff" />
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>Invite code</div>
                  <div
                    style={{
                      fontSize: 19,
                      fontWeight: 800,
                      letterSpacing: 2,
                      color: COIN_GOLD,
                      fontVariantNumeric: "tabular-nums",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {clean || "—"}
                  </div>
                </div>
                <div style={{ flex: 1 }} />
                <span style={{ fontSize: 12, color: "var(--color-text-muted)", textAlign: "right" }}>
                  applied
                  <br />
                  automatically
                </span>
              </div>

              <ul style={{ listStyle: "none", padding: 0, margin: "18px 0 0" }}>
                {[
                  `${WELCOME_COINS} ByteCoins the moment you sign up`,
                  "5 GB of extra storage, free",
                  "Spend coins in any ByteBox creator store",
                ].map((line) => (
                  <li
                    key={line}
                    style={{ display: "flex", gap: 10, alignItems: "flex-start", marginBottom: 9, fontSize: 14, color: "var(--color-text)" }}
                  >
                    <span style={{ color: COIN_GOLD, fontWeight: 800 }}>✓</span>
                    {line}
                  </li>
                ))}
              </ul>

              <button
                onClick={open}
                style={{ marginTop: 18, width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 9, padding: "14px", fontSize: 15, fontWeight: 600, color: "#fff", background: "var(--color-accent)", border: "none", borderRadius: 12, cursor: "pointer" }}
              >
                <Smartphone size={19} /> Claim in ByteBox
              </button>
              <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--color-text-faint)", textAlign: "center" }}>
                Your code is applied automatically — no typing needed.
              </div>
            </div>
          </div>

          {platform === "desktop" && (
            <div style={{ marginTop: 18, textAlign: "center" }}>
              <div style={{ fontSize: 13.5, color: "var(--color-text-muted)", marginBottom: 12 }}>
                Open this link on your phone, or get the app
              </div>
              <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
                <AndroidButton />
                <IosButton />
              </div>
            </div>
          )}
        </div>
      </div>

      <Footer />
    </div>
  );
}
