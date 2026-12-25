import { useEffect, useRef, useState } from "react";
import { Play, RotateCcw, Smartphone } from "lucide-react";

// The shared-video player, TeraBox model: everyone who opens a link gets a short
// muted preview against the REAL stream (so every already-transcoded video works
// with no teaser asset), then a wall. "Watch full video" deliberately does NOT
// play here: full playback lives in the app, so the button deep-links into
// ByteBox (store fallback on phones, /download on desktop) via onOpenApp.
export function SharePlayer({
  streamUrl,
  posterUrl,
  previewSeconds,
  onOpenApp,
}: {
  streamUrl: string;
  posterUrl?: string;
  previewSeconds: number;
  onOpenApp: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [gated, setGated] = useState(false);
  // Synchronous mirror of `gated` for media-event handlers. Media events
  // (canplay after a seek/stall, play) can fire between pause() and React's
  // re-render, when the state closure is stale — the ref can't go stale, so the
  // wall can never be raced into resuming playback underneath it.
  const gatedRef = useRef(false);
  // True when the wall cut the clip short; false when the clip simply ended
  // (shorter than the preview window), which softens the copy.
  const [cutShort, setCutShort] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  // Autoplay can be refused (data-saver, low-power mode) — then we show a
  // tap-to-play badge instead of a video that silently never starts.
  const [needsTap, setNeedsTap] = useState(false);

  useEffect(() => {
    gatedRef.current = false;
    setGated(false);
    setCutShort(false);
    setElapsed(0);
    setNeedsTap(false);
  }, [streamUrl]);

  function gate(wasCutShort: boolean) {
    gatedRef.current = true;
    setCutShort(wasCutShort);
    setGated(true);
  }

  function onTimeUpdate() {
    const v = ref.current;
    if (!v || gatedRef.current) return;
    if (v.currentTime >= previewSeconds) {
      v.pause();
      setElapsed(previewSeconds);
      gate(true);
      return;
    }
    setElapsed(v.currentTime);
  }

  function startPreview() {
    const v = ref.current;
    if (!v) return;
    setNeedsTap(false);
    void v.play().catch(() => setNeedsTap(true));
  }

  function replayPreview() {
    const v = ref.current;
    if (!v) return;
    gatedRef.current = false;
    setGated(false);
    setCutShort(false);
    setElapsed(0);
    v.currentTime = 0;
    void v.play().catch(() => setNeedsTap(true));
  }

  const pct = Math.min(100, Math.round((elapsed / previewSeconds) * 100));

  return (
    <div style={{ position: "relative", background: "#000", display: "grid", placeItems: "center" }}>
      <video
        ref={ref}
        src={streamUrl}
        poster={posterUrl || undefined}
        muted
        autoPlay
        playsInline
        onTimeUpdate={onTimeUpdate}
        onEnded={() => gate(false)}
        onPlay={() => {
          // Once walled, any play attempt (stale-closure canplay, OS media keys)
          // is immediately re-paused: nothing plays under the wall.
          if (gatedRef.current) {
            ref.current?.pause();
            return;
          }
          setNeedsTap(false);
        }}
        onCanPlay={() => {
          if (!gatedRef.current && ref.current?.paused) startPreview();
        }}
        style={{ width: "100%", maxHeight: "70vh", display: "block", background: "#000" }}
      />

      {!gated && (
        <>
          <span style={{ position: "absolute", top: 10, left: 12, fontSize: 11.5, fontWeight: 500, color: "#fff", background: "rgba(0,0,0,0.55)", padding: "3px 9px", borderRadius: 6 }}>
            Preview · {previewSeconds}s
          </span>
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 3, background: "rgba(255,255,255,0.2)" }}>
            <div style={{ width: `${pct}%`, height: "100%", background: "var(--color-accent)", transition: "width .2s linear" }} />
          </div>
        </>
      )}

      {needsTap && !gated && (
        <button
          onClick={startPreview}
          aria-label="Play preview"
          style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", background: "rgba(0,0,0,0.35)", border: "none", cursor: "pointer" }}
        >
          <span style={{ width: 62, height: 62, borderRadius: 31, background: "rgba(0,0,0,0.55)", display: "grid", placeItems: "center" }}>
            <Play size={30} color="#fff" fill="#fff" />
          </span>
        </button>
      )}

      {gated && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(8,10,15,0.84)",
            backdropFilter: "blur(6px)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            textAlign: "center",
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 500, color: "#fff" }}>
            {cutShort ? `That's the ${previewSeconds}s preview` : "Preview finished"}
          </div>
          <div style={{ fontSize: 13, color: "rgba(231,236,243,0.7)", marginTop: 4, maxWidth: 290 }}>
            Watch the full video free in the ByteBox app.
          </div>
          <button
            onClick={onOpenApp}
            style={{ marginTop: 16, display: "inline-flex", alignItems: "center", gap: 9, padding: "12px 22px", fontSize: 15, fontWeight: 500, color: "#fff", background: "var(--color-accent)", border: "none", borderRadius: 11, cursor: "pointer" }}
          >
            <Smartphone size={18} /> Watch full video
          </button>
          <button
            onClick={replayPreview}
            style={{ marginTop: 12, display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "rgba(231,236,243,0.55)", background: "transparent", border: "none", cursor: "pointer" }}
          >
            <RotateCcw size={13} /> Replay preview
          </button>
        </div>
      )}
    </div>
  );
}
