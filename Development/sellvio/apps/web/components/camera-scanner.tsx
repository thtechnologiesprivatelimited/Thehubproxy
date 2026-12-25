"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, AlertTriangle } from "lucide-react";

/**
 * Camera scanning, for sellers with no scanner hardware.
 *
 * Uses the browser's own BarcodeDetector rather than shipping a decoding
 * library — it is hardware accelerated, and on the Android phones most Indian
 * sellers use it is already there. Where it is missing, which is mainly iOS
 * Safari, the component says so plainly instead of failing silently.
 *
 * A hardware scanner remains the better tool at a packing bench. This exists so
 * nobody is blocked from trying the feature.
 */

type BarcodeDetectorLike = {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue: string }>>;
};

declare global {
  interface Window {
    BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

/** A camera reads the same label many times a second; ignore repeats. */
const REPEAT_COOLDOWN_MS = 2500;

export function CameraScanner({ onCode }: { onCode: (code: string) => void }) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const [supported, setSupported] = useState<boolean | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    setSupported(typeof window !== "undefined" && "BarcodeDetector" in window);
  }, []);

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setActive(false);
  }, []);

  useEffect(() => stop, [stop]);

  const start = useCallback(async () => {
    setError("");
    if (!window.BarcodeDetector) {
      setError("This browser cannot scan with the camera. Chrome on Android can.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setActive(true);

      const detector = new window.BarcodeDetector({
        formats: ["ean_13", "ean_8", "code_128", "code_39", "upc_a", "upc_e", "itf"],
      });

      const tick = async () => {
        const video = videoRef.current;
        if (video && video.readyState >= 2) {
          try {
            const found = await detector.detect(video);
            const code = found[0]?.rawValue?.trim();
            if (code) {
              const now = Date.now();
              const last = lastRef.current;
              const isRepeat =
                last.code === code && now - last.at < REPEAT_COOLDOWN_MS;
              if (!isRepeat) {
                lastRef.current = { code, at: now };
                onCode(code);
              }
            }
          } catch {
            // A dropped frame is not worth reporting; the next one will do.
          }
        }
        rafRef.current = requestAnimationFrame(() => void tick());
      };
      void tick();
    } catch {
      setError("Camera permission is needed to scan.");
      stop();
    }
  }, [onCode, stop]);

  if (supported === false) {
    return (
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <AlertTriangle className="h-3 w-3" />
        Camera scanning needs Chrome on Android. A USB or Bluetooth scanner works
        anywhere.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <button
        onClick={() => (active ? stop() : void start())}
        className="inline-flex h-9 items-center gap-2 rounded-md border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted"
      >
        {active ? (
          <>
            <CameraOff className="h-3.5 w-3.5" />
            Stop camera
          </>
        ) : (
          <>
            <Camera className="h-3.5 w-3.5" />
            Scan with camera
          </>
        )}
      </button>

      {active && (
        <div className="relative overflow-hidden rounded-lg border border-border">
          <video
            ref={videoRef}
            muted
            playsInline
            className="aspect-video w-full bg-black object-cover"
          />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="h-20 w-3/4 rounded-md border-2 border-white/70" />
          </div>
        </div>
      )}

      {error && (
        <p className="flex items-start gap-1.5 text-[11px] text-destructive">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
}
