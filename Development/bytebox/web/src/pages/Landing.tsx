import { useQuery } from "@tanstack/react-query";
import { Check, CircleSlash, Lock, Minus, PlayCircle, ShieldCheck, Sparkles, UploadCloud } from "lucide-react";
import { api } from "../lib/api";
import { Footer, NavBar } from "../components/Brand";
import { AndroidButton, IosButton } from "../components/DownloadButtons";
import { PhoneFrame, ScreenShot } from "../components/PhoneMock";

const features = [
  { icon: <Lock size={20} />, title: "End-to-end encrypted", body: "Your photos and files are locked to you. We can't read them, and neither can anyone else." },
  { icon: <CircleSlash size={20} />, title: "No ads, no walls", body: "No popups, no pre-roll, no upsell screens between you and your stuff." },
  { icon: <UploadCloud size={20} />, title: "Backup that runs itself", body: "Your camera roll copies up quietly in the background. Set it once and forget it." },
  { icon: <PlayCircle size={20} />, title: "Play it in the app", body: "Tap any clip and it plays instantly. No download, no waiting, no buffering wall." },
  { icon: <Sparkles size={20} />, title: "Byte AI on your phone", body: "Ask about your files, find a photo by describing it, get a quick summary — runs on device." },
  { icon: <ShieldCheck size={20} />, title: "Share with one tap", body: "Send a link. They preview it right away and save it in a tap. You decide when it expires." },
];

const showcase = [
  {
    src: "/screen-ai.png",
    alt: "Byte AI assistant inside ByteBox",
    eyebrow: "Byte AI",
    title: "Your on-device cloud assistant",
    body: "Byte AI lives inside ByteBox and runs on your phone. Ask it to find that beach video, pull up last month's receipts, or tidy up duplicates. Nothing leaves your device to make it work.",
  },
  {
    src: "/screen-backup.png",
    alt: "Automatic photo and video backup",
    eyebrow: "Automatic backup",
    title: "Every photo, safe the moment you take it",
    body: "Turn it on once. New photos and videos back up in the background over Wi-Fi, so a lost phone never means lost memories. A full terabyte, free.",
  },
  {
    src: "/screen-files.png",
    alt: "Files and instant in-app video in ByteBox",
    eyebrow: "Instant video",
    title: "Open it, watch it, done",
    body: "Your files stay organized and your videos play the second you tap them. Adaptive quality keeps things smooth on a train or on Wi-Fi, with no ads around the player.",
  },
  {
    src: "/screen-premium.png",
    alt: "ByteBox Premium plan",
    eyebrow: "Premium",
    title: "More room when you outgrow a terabyte",
    body: "Free already gives you 1 TB. Go Premium for unlimited storage, full-speed transfers, and source-quality playback. Same clean app, more headroom.",
  },
];

export function Landing() {
  const { data } = useQuery({ queryKey: ["plans"], queryFn: () => api.plans() });
  const plans = data?.plans ?? [];

  return (
    <div>
      <NavBar />

      <section style={{ maxWidth: 1080, margin: "0 auto", padding: "70px 22px 40px", display: "grid", gridTemplateColumns: "1.1fr 0.9fr", gap: 40, alignItems: "center" }} className="hero">
        <div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 13, fontWeight: 500, color: "var(--color-accent)", background: "var(--color-accent-soft)", padding: "6px 12px", borderRadius: 20, marginBottom: 18 }}>
            <Lock size={13} /> 1 TB free. Encrypted. No ads.
          </div>
          <h1 style={{ fontSize: 46, lineHeight: 1.08, fontWeight: 600, margin: "0 0 16px", letterSpacing: "-0.02em", color: "var(--color-text)" }}>
            Unlimited backup,<br />minus the noise.
          </h1>
          <p style={{ fontSize: 18, color: "var(--color-text-muted)", margin: "0 0 28px", lineHeight: 1.6 }}>
            ByteBox backs up your photos and videos, plays them back instantly, and keeps every file
            end-to-end encrypted. A terabyte free, a Byte AI assistant on board, and not a single ad.
          </p>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <AndroidButton large />
            <IosButton large />
          </div>
          <div style={{ fontSize: 13, color: "var(--color-text-faint)", marginTop: 14 }}>
            Free on Google Play · installs in seconds · iOS coming soon
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "center" }}>
          <PhoneFrame>
            <ScreenShot src="/screen-home.png" alt="ByteBox home — your files, backups and Byte AI" />
          </PhoneFrame>
        </div>
      </section>

      <section id="features" style={{ maxWidth: 1080, margin: "0 auto", padding: "40px 22px" }}>
        <h2 style={{ fontSize: 26, fontWeight: 600, textAlign: "center", margin: "0 0 8px", color: "var(--color-text)" }}>Everything you wanted, nothing you didn't</h2>
        <p style={{ textAlign: "center", color: "var(--color-text-muted)", margin: "0 0 34px" }}>
          The familiar cloud app you know, rebuilt around privacy and a terabyte that's actually free.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16 }}>
          {features.map((f) => (
            <div key={f.title} style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 14, padding: 20, boxShadow: "0 1px 2px rgba(15,23,42,0.04)" }}>
              <span style={{ display: "grid", placeItems: "center", width: 38, height: 38, borderRadius: 10, background: "var(--color-accent-soft)", color: "var(--color-accent)" }}>{f.icon}</span>
              <div style={{ fontSize: 16, fontWeight: 600, marginTop: 14, color: "var(--color-text)" }}>{f.title}</div>
              <div style={{ fontSize: 14, color: "var(--color-text-muted)", marginTop: 5, lineHeight: 1.55 }}>{f.body}</div>
            </div>
          ))}
        </div>
      </section>

      {showcase.map((s, i) => {
        const imageFirst = i % 2 === 1;
        const phone = (
          <div style={{ display: "flex", justifyContent: "center" }}>
            <PhoneFrame width={236}>
              <ScreenShot src={s.src} alt={s.alt} />
            </PhoneFrame>
          </div>
        );
        const text = (
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--color-accent)", marginBottom: 10 }}>{s.eyebrow}</div>
            <h2 style={{ fontSize: 26, fontWeight: 600, margin: "0 0 12px", color: "var(--color-text)", letterSpacing: "-0.01em" }}>{s.title}</h2>
            <p style={{ fontSize: 16, color: "var(--color-text-muted)", lineHeight: 1.6, margin: 0 }}>{s.body}</p>
          </div>
        );
        return (
          <section
            key={s.src}
            style={{ maxWidth: 1080, margin: "0 auto", padding: "44px 22px", display: "grid", gridTemplateColumns: imageFirst ? "0.9fr 1.1fr" : "1.1fr 0.9fr", gap: 44, alignItems: "center" }}
            className="showcase"
          >
            {imageFirst ? phone : text}
            {imageFirst ? text : phone}
          </section>
        );
      })}

      <section id="pricing" style={{ maxWidth: 760, margin: "0 auto", padding: "40px 22px" }}>
        <h2 style={{ fontSize: 26, fontWeight: 600, textAlign: "center", margin: "0 0 8px", color: "var(--color-text)" }}>Simple, honest pricing</h2>
        <p style={{ textAlign: "center", color: "var(--color-text-muted)", margin: "0 0 30px" }}>Start with a terabyte for free. Upgrade only if you outgrow it.</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 16 }}>
          {plans.map((p) => {
            const featured = p.id === "premium";
            const rows = featured
              ? ["Unlimited storage", "Full-speed transfers", "Source-quality playback", "20 GB per file", "Priority support"]
              : ["1 TB storage", "End-to-end encrypted", "Ad-free, always", "In-app video streaming", "Byte AI assistant"];
            const off = featured ? [] : ["Full-speed transfers"];
            return (
              <div key={p.id} style={{ position: "relative", background: "var(--color-surface)", border: featured ? "2px solid var(--color-accent)" : "1px solid var(--color-border)", borderRadius: 16, padding: 22, boxShadow: featured ? "0 8px 30px rgba(37,99,235,0.12)" : "0 1px 2px rgba(15,23,42,0.04)" }}>
                {featured && <span style={{ position: "absolute", top: -11, left: 20, fontSize: 12, fontWeight: 600, padding: "3px 11px", borderRadius: 8, background: "var(--color-accent)", color: "#fff" }}>Most popular</span>}
                <div style={{ fontSize: 15, fontWeight: 600, color: "var(--color-text)" }}>{p.name}</div>
                <div style={{ margin: "8px 0 16px" }}>
                  <span style={{ fontSize: 28, fontWeight: 600, color: "var(--color-text)" }}>₹{Math.round(p.price_inr / 100)}</span>
                  <span style={{ fontSize: 13.5, color: "var(--color-text-faint)" }}>{p.price_inr === 0 ? "/forever" : "/month"}</span>
                </div>
                {rows.map((r) => (
                  <div key={r} style={{ display: "flex", alignItems: "center", gap: 9, padding: "5px 0", fontSize: 13.5, color: "var(--color-text)" }}>
                    <Check size={16} color="var(--color-success)" /> {r}
                  </div>
                ))}
                {off.map((r) => (
                  <div key={r} style={{ display: "flex", alignItems: "center", gap: 9, padding: "5px 0", fontSize: 13.5, color: "var(--color-text-faint)" }}>
                    <Minus size={16} color="var(--color-text-faint)" /> {r}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </section>

      <section style={{ maxWidth: 760, margin: "0 auto", padding: "30px 22px 10px", textAlign: "center" }}>
        <h2 style={{ fontSize: 24, fontWeight: 600, margin: "0 0 18px", color: "var(--color-text)" }}>Get ByteBox</h2>
        <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
          <AndroidButton large />
          <IosButton large />
        </div>
      </section>

      <Footer />
    </div>
  );
}
