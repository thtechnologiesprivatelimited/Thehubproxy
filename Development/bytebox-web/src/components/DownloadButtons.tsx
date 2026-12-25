import { Apple, Smartphone } from "lucide-react";
import { appConfig } from "../config";
import { absoluteApkUrl } from "../lib/platform";

export function AndroidButton({ large = false }: { large?: boolean }) {
  return (
    <a
      href={absoluteApkUrl()}
      download
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 11,
        padding: large ? "14px 22px" : "11px 18px",
        background: "var(--color-accent)",
        color: "#fff",
        borderRadius: 12,
        textDecoration: "none",
        fontWeight: 500,
      }}
    >
      <Smartphone size={large ? 24 : 20} />
      <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.15, alignItems: "flex-start" }}>
        <span style={{ fontSize: 11, opacity: 0.85 }}>Download APK</span>
        <span style={{ fontSize: large ? 16 : 14 }}>for Android</span>
      </span>
    </a>
  );
}

export function IosButton({ large = false }: { large?: boolean }) {
  const enabled = !!appConfig.iosUrl;
  return (
    <a
      href={enabled ? appConfig.iosUrl : undefined}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 11,
        padding: large ? "14px 22px" : "11px 18px",
        background: "transparent",
        color: enabled ? "var(--color-text)" : "var(--color-text-faint)",
        border: "1px solid var(--color-border)",
        borderRadius: 12,
        textDecoration: "none",
        fontWeight: 500,
        cursor: enabled ? "pointer" : "default",
      }}
    >
      <Apple size={large ? 24 : 20} />
      <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.15, alignItems: "flex-start" }}>
        <span style={{ fontSize: 11, opacity: 0.7 }}>{enabled ? "Download on the" : "Coming soon to"}</span>
        <span style={{ fontSize: large ? 16 : 14 }}>App Store</span>
      </span>
    </a>
  );
}
