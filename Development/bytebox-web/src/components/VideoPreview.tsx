import { useEffect, useRef, useState } from "react";
import { Lock, RotateCcw, Smartphone } from "lucide-react";

// Plays a short muted teaser of a shared video, then gates the rest behind the
// app — the TeraBox-style preview wall. Falls back to a bundled sample clip if
// the API hasn't produced a teaser asset yet.
export function VideoPreview({
  src,
  posterUrl,
  fallbackSrc = "/sample-preview.mp4",
  previewSeconds = 5,
  onOpenApp,
}: {
  src: string;
  posterUrl?: string;
  fallbackSrc?: string;
  previewSeconds?: number;
  onOpenApp: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [currentSrc, setCurrentSrc] = useState(src || fallbackSrc);
  const [gated, setGated] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    setCurrentSrc(src || fallbackSrc);
    setGated(false);
    setElapsed(0);
  }, [src, fallbackSrc]);

  function onTimeUpdate() {
    const v = ref.current;
    if (!v) return;
    if (v.currentTime >= previewSeconds) {
      v.pause();
      setElapsed(previewSeconds);
      setGated(true);
    } else {
      setElapsed(v.currentTime);
    }
  }

  function replay() {
    const v = ref.current;
    if (!v) return;
    setGated(false);
    setElapsed(0);
    v.currentTime = 0;
    void v.play();
  }

  const pct = Math.min(100, Math.round((elapsed / previewSeconds) * 100));

  return (
    <div style={{ position: "relative", background: "#0c0f14", aspectRatio: "16 / 9", overflow: "hidden" }}>
      <video
        ref={ref}
        src={currentSrc}
        poster={posterUrl || undefined}
        muted
        autoPlay
        playsInline
        onTimeUpdate={onTimeUpdate}
        onEnded={() => setGated(true)}
        onError={() => {
          if (currentSrc !== fallbackSrc) setCurrentSrc(fallbackSrc);
        }}
        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
      />

      {!gated && (
        <>
          <span style={{ position: "absolute", top: 10, left: 12, fontSize: 11.5, fontWeight: 500, color: "#fff", background: "rgba(0,0,0,0.55)", padding: "3px 9px", borderRadius: 6 }}>
            Preview
          </span>
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 3, background: "rgba(255,255,255,0.2)" }}>
            <div style={{ width: `${pct}%`, height: "100%", background: "var(--color-accent)", transition: "width .2s linear" }} />
          </div>
        </>
      )}

      {gated && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(8,10,15,0.82)",
            backdropFilter: "blur(6px)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            textAlign: "center",
          }}
        >
          <span style={{ width: 46, height: 46, borderRadius: 23, background: "rgba(37,99,235,0.22)", display: "grid", placeItems: "center", marginBottom: 12 }}>
            <Lock size={22} color="#bcd2ff" />
          </span>
          <div style={{ fontSize: 15, fontWeight: 500, color: "#fff" }}>That's the {previewSeconds}s preview</div>
          <div style={{ fontSize: 13, color: "rgba(231,236,243,0.7)", marginTop: 4, maxWidth: 280 }}>
            Open ByteBox to watch the full video — free, no ads.
          </div>
          <button
            onClick={onOpenApp}
            style={{ marginTop: 16, display: "inline-flex", alignItems: "center", gap: 9, padding: "11px 20px", fontSize: 14.5, fontWeight: 500, color: "#fff", background: "var(--color-accent)", border: "none", borderRadius: 11, cursor: "pointer" }}
          >
            <Smartphone size={18} /> Keep watching in the app
          </button>
          <button
            onClick={replay}
            style={{ marginTop: 12, display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "rgba(231,236,243,0.6)", background: "transparent", border: "none", cursor: "pointer" }}
          >
            <RotateCcw size={13} /> Replay preview
          </button>
        </div>
      )}
    </div>
  );
}
