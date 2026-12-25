import { useEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import { Smartphone, UsersRound } from "lucide-react";
import { Logo } from "../components/Brand";
import { AndroidButton, IosButton } from "../components/DownloadButtons";
import { detectPlatform, openDeep } from "../lib/platform";

/// Landing for channel (/c/<token>) and group (/g/<token>) invite links.
/// The app claims these paths as verified App Links, so users with ByteBox
/// installed never see this page. Everyone else lands here: on Android we
/// immediately fire the intent (app if present, else Play Store with the
/// invite carried in the install referrer); desktop gets the store pitch.
export function InviteOpen({ kind }: { kind: "c" | "g" }) {
  const { token = "" } = useParams();
  const platform = detectPlatform();
  const attempted = useRef(false);

  const deepPath = `${kind}/${token}`;
  const noun = kind === "c" ? "channel" : "group";

  useEffect(() => {
    if (platform !== "android" || attempted.current || !token) return;
    attempted.current = true;
    // Give the page one paint so the fallback UI exists if the intent bounces.
    const t = window.setTimeout(() => openDeep(deepPath), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        <div style={{ width: 430, maxWidth: "100%", textAlign: "center" }}>
          <span style={{ width: 64, height: 64, borderRadius: 32, background: "var(--color-accent-soft)", display: "inline-grid", placeItems: "center" }}>
            <UsersRound size={30} color="var(--color-accent)" />
          </span>
          <h1 style={{ fontSize: 21, fontWeight: 600, margin: "16px 0 6px" }}>
            You're invited to a ByteBox {noun}
          </h1>
          <p style={{ fontSize: 14.5, color: "var(--color-text-muted)", margin: "0 0 22px", lineHeight: 1.55 }}>
            {platform === "android"
              ? "Opening ByteBox… if nothing happens, tap the button below."
              : `Join this ${noun} in the ByteBox app.`}
          </p>

          {platform === "desktop" ? (
            <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
              <AndroidButton />
              <IosButton />
            </div>
          ) : (
            <>
              <button
                onClick={() => openDeep(deepPath)}
                style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 9, padding: "13px", fontSize: 15, fontWeight: 500, color: "#fff", background: "var(--color-accent)", border: "none", borderRadius: 12, cursor: "pointer" }}
              >
                <Smartphone size={19} /> Open in ByteBox
              </button>
              <div style={{ marginTop: 14, fontSize: 12.5, color: "var(--color-text-faint)" }}>
                Don't have the app? Opening will take you to Google Play.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
