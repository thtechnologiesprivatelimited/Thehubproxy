import { Apple, Play } from "lucide-react";
import { appConfig } from "../config";

export function AndroidButton({ large = false }: { large?: boolean }) {
  return (
    <a
      href={appConfig.playStoreUrl}
      target="_blank"
      rel="noopener noreferrer"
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
      <Play size={large ? 24 : 20} />
      <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.15, alignItems: "flex-start" }}>
        <span style={{ fontSize: 11, opacity: 0.85 }}>GET IT ON</span>
        <span style={{ fontSize: large ? 16 : 14 }}>Google Play</span>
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
