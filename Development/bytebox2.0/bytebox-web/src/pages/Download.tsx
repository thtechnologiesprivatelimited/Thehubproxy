import { ShieldCheck } from "lucide-react";
import { Footer, NavBar } from "../components/Brand";
import { AndroidButton, IosButton } from "../components/DownloadButtons";
import { PhoneFrame, ScreenShot } from "../components/PhoneMock";
import { appConfig } from "../config";

const steps = [
  "Tap “Download APK for Android”.",
  "Open the downloaded file. If prompted, allow installs from your browser.",
  "Open ByteBox, sign in, and your 1 TB is ready.",
];

export function Download() {
  return (
    <div>
      <NavBar />
      <section style={{ maxWidth: 1080, margin: "0 auto", padding: "60px 22px", display: "grid", gridTemplateColumns: "1.1fr 0.9fr", gap: 40, alignItems: "center" }} className="hero">
        <div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 13, fontWeight: 500, color: "var(--color-accent)", background: "var(--color-accent-soft)", padding: "6px 12px", borderRadius: 20, marginBottom: 18 }}>
            ByteBox · Unlimited Backup
          </div>
          <h1 style={{ fontSize: 38, fontWeight: 600, margin: "0 0 12px", letterSpacing: "-0.02em", color: "var(--color-text)" }}>Get ByteBox</h1>
          <p style={{ fontSize: 17, color: "var(--color-text-muted)", margin: "0 0 24px", lineHeight: 1.6 }}>
            Install on Android in seconds with a direct APK, no store needed. 1 TB free, end-to-end
            encrypted, and Byte AI built in. iOS is on the way.
          </p>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
            <AndroidButton large />
            <IosButton large />
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 13, color: "var(--color-text-faint)" }}>
            <ShieldCheck size={14} /> Version {appConfig.apkVersion} · Android 8.0+
          </div>

          <div style={{ marginTop: 32 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 14, color: "var(--color-text)" }}>Installing the APK</div>
            <ol style={{ margin: 0, paddingLeft: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 12 }}>
              {steps.map((s, i) => (
                <li key={i} style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                  <span style={{ flexShrink: 0, width: 24, height: 24, borderRadius: 12, background: "var(--color-accent-soft)", color: "var(--color-accent)", display: "grid", placeItems: "center", fontSize: 13, fontWeight: 600 }}>{i + 1}</span>
                  <span style={{ fontSize: 14.5, color: "var(--color-text-muted)", lineHeight: 1.5 }}>{s}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "center" }}>
          <PhoneFrame>
            <ScreenShot src="/screen-home.png" alt="ByteBox home — your files, backups and Byte AI" />
          </PhoneFrame>
        </div>
      </section>

      <section style={{ maxWidth: 1080, margin: "0 auto", padding: "10px 22px 40px" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 18, justifyItems: "center" }}>
          {[
            { src: "/screen-ai.png", alt: "Byte AI assistant", label: "Byte AI" },
            { src: "/screen-files.png", alt: "Files and in-app video", label: "Files & video" },
            { src: "/screen-backup.png", alt: "Automatic backup", label: "Auto backup" },
            { src: "/screen-premium.png", alt: "ByteBox Premium", label: "Premium" },
          ].map((s) => (
            <div key={s.src} style={{ textAlign: "center" }}>
              <PhoneFrame width={168}>
                <ScreenShot src={s.src} alt={s.alt} />
              </PhoneFrame>
              <div style={{ fontSize: 13, fontWeight: 500, color: "var(--color-text-muted)", marginTop: 12 }}>{s.label}</div>
            </div>
          ))}
        </div>
      </section>

      <Footer />
    </div>
  );
}
