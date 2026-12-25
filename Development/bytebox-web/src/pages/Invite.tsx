import { useParams } from "react-router-dom";
import { Hash, Smartphone, Users } from "lucide-react";
import { Footer, Logo } from "../components/Brand";
import { AndroidButton, IosButton } from "../components/DownloadButtons";
import { detectPlatform, openInApp } from "../lib/platform";

/// Landing for a channel (/c/<token>) or group (/g/<token>) invite link. When the
/// ByteBox app is installed, the verified App Link opens it directly and this
/// page is never seen; otherwise it offers "Open in ByteBox" (which deep-links
/// via the custom scheme, falling back to the APK) and download buttons.
export function Invite({ kind }: { kind: "channel" | "group" }) {
  const { token = "" } = useParams();
  const platform = detectPlatform();
  const deepPath = kind === "channel" ? `c/${token}` : `g/${token}`;
  const label = kind === "channel" ? "channel" : "group";
  const Icon = kind === "channel" ? Hash : Users;

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "16px 22px", borderBottom: "1px solid var(--color-border)" }}>
        <div style={{ maxWidth: 1080, margin: "0 auto", display: "flex", alignItems: "center" }}>
          <Logo />
          <div style={{ flex: 1 }} />
          <a href="/download" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--color-accent)", background: "var(--color-accent-soft)", padding: "8px 15px", borderRadius: 9, textDecoration: "none" }}>
            Get the app
          </a>
        </div>
      </div>

      <div style={{ flex: 1, display: "grid", placeItems: "center", padding: 22 }}>
        <div style={{ width: 430, maxWidth: "100%" }}>
          <div style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 16, padding: "26px 22px", textAlign: "center" }}>
            <span style={{ width: 64, height: 64, borderRadius: 32, background: "var(--color-accent-soft)", display: "inline-grid", placeItems: "center" }}>
              <Icon size={30} color="var(--color-accent)" />
            </span>
            <h1 style={{ fontSize: 20, fontWeight: 600, marginTop: 16 }}>You're invited to a {label}</h1>
            <p style={{ color: "var(--color-text-muted)", marginTop: 6, fontSize: 14 }}>
              Open this invite in ByteBox to join the {label}.
            </p>

            <button
              onClick={() => openInApp(deepPath)}
              style={{ marginTop: 20, width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 9, padding: "13px", fontSize: 15, fontWeight: 500, color: "#fff", background: "var(--color-accent)", border: "none", borderRadius: 12, cursor: "pointer" }}
            >
              <Smartphone size={19} /> Open in ByteBox
            </button>
          </div>

          {platform === "desktop" ? (
            <div style={{ marginTop: 18, textAlign: "center" }}>
              <div style={{ fontSize: 13.5, color: "var(--color-text-muted)", marginBottom: 12 }}>
                Open on your phone, or get the app to join
              </div>
              <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
                <AndroidButton />
                <IosButton />
              </div>
            </div>
          ) : (
            <div style={{ marginTop: 14, textAlign: "center", fontSize: 12.5, color: "var(--color-text-faint)" }}>
              Don't have the app? Opening will take you to the download.
            </div>
          )}
        </div>
      </div>

      <Footer />
    </div>
  );
}
