import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import { Download, FileText, Image as ImageIcon, Lock, Music, Play, Smartphone } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { Footer, Logo } from "../components/Brand";
import { AndroidButton, IosButton } from "../components/DownloadButtons";
import { detectPlatform, openInApp } from "../lib/platform";
import { formatBytes } from "../lib/format";
import { VideoPreview } from "../components/VideoPreview";
import { SharePlayer } from "../components/SharePlayer";
import type { ShareView } from "../lib/types";

// Seconds of a shared video anyone can watch before the "Watch full video" wall.
// Server-driven (`preview_seconds`); this is only the floor used while an older
// API still reports its old 5s default.
const PREVIEW_SECONDS_FALLBACK = 10;

function poster(kind: string) {
  if (kind === "video") return <Play size={34} color="#fff" />;
  if (kind === "image") return <ImageIcon size={30} color="var(--color-text-muted)" />;
  if (kind === "audio") return <Music size={30} color="var(--color-text-muted)" />;
  return <FileText size={30} color="var(--color-text-muted)" />;
}

export function Share() {
  const { token = "" } = useParams();
  const platform = detectPlatform();
  const { data, isLoading, error } = useQuery<ShareView>({
    queryKey: ["share", token],
    queryFn: () => api.getShare(token),
    retry: false,
  });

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
        {isLoading && <div style={{ color: "var(--color-text-muted)" }}>Loading…</div>}

        {error && (
          <div style={{ textAlign: "center" }}>
            <Lock size={34} color="var(--color-text-faint)" />
            <h1 style={{ fontSize: 20, fontWeight: 500, marginTop: 14 }}>Link unavailable</h1>
            <p style={{ color: "var(--color-text-muted)", marginTop: 4 }}>
              {error instanceof ApiError ? error.message : "This link is invalid or was removed."}
            </p>
          </div>
        )}

        {data && (
          <div style={{ width: "100%", maxWidth: 430 }}>
            <div style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 16, overflow: "hidden" }}>
              {data.file.kind === "video" && data.stream_url ? (
                // Short preview first, then "Watch full video" plays the whole
                // clip right here — the same wall the app shows.
                <SharePlayer
                  streamUrl={data.stream_url}
                  posterUrl={data.poster_url}
                  previewSeconds={Math.max(data.preview_seconds || 0, PREVIEW_SECONDS_FALLBACK)}
                  onOpenApp={() => openInApp(token)}
                />
              ) : data.file.kind === "video" ? (
                // No public stream (password-gated link, or transcode still
                // running): teaser clip only, full playback lives in the app.
                <VideoPreview
                  src={data.preview_url}
                  posterUrl={data.poster_url}
                  previewSeconds={Math.max(data.preview_seconds || 0, PREVIEW_SECONDS_FALLBACK)}
                  onOpenApp={() => openInApp(token)}
                />
              ) : (
                <div style={{ height: 200, background: "var(--color-surface-2)", display: "grid", placeItems: "center", position: "relative" }}>
                  <span style={{ width: 60, height: 60, borderRadius: 30, background: "var(--color-accent-soft)", display: "grid", placeItems: "center" }}>
                    {poster(data.file.kind)}
                  </span>
                </div>
              )}
              <div style={{ padding: "18px 20px" }}>
                <div style={{ fontSize: 17, fontWeight: 500 }}>{data.file.name}</div>
                <div style={{ fontSize: 13.5, color: "var(--color-text-muted)", marginTop: 4 }}>
                  {formatBytes(data.file.size_bytes)} · {data.file.kind} · shared by {data.owner_name}
                </div>

                <button
                  onClick={() => openInApp(token)}
                  style={{ marginTop: 18, width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 9, padding: "13px", fontSize: 15, fontWeight: 500, color: "#fff", background: "var(--color-accent)", border: "none", borderRadius: 12, cursor: "pointer" }}
                >
                  <Smartphone size={19} /> Open in ByteBox
                </button>

                {data.permission === "download" && (
                  <button
                    onClick={() => openInApp(token)}
                    style={{ marginTop: 10, width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 9, padding: "12px", fontSize: 14, fontWeight: 500, color: "var(--color-text)", background: "transparent", border: "1px solid var(--color-border)", borderRadius: 12, cursor: "pointer" }}
                  >
                    <Download size={17} /> Save to your ByteBox
                  </button>
                )}
              </div>
            </div>

            {platform === "desktop" ? (
              <div style={{ marginTop: 18, textAlign: "center" }}>
                <div style={{ fontSize: 13.5, color: "var(--color-text-muted)", marginBottom: 12 }}>
                  Open on your phone, or get the app to save this file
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
        )}
      </div>

      <Footer />
    </div>
  );
}
