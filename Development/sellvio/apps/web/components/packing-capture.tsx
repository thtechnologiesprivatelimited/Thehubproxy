"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Video, Square, Loader2, AlertTriangle } from "lucide-react";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";
import {
  enqueue,
  dequeue,
  pending,
  recordAttempt,
  MAX_ATTEMPTS,
  type QueuedUpload,
} from "@/lib/capture-queue";

/** Packing proof, not footage. Fifteen seconds is plenty and keeps files ~1 MB. */
const MAX_MS = 15_000;
/** 480p at a low bitrate. Compressed on the device, before it costs anyone bandwidth. */
const VIDEO_BITS_PER_SECOND = 600_000;

type CreateUploadResult = {
  captureId: string;
  uploadUrl: string;
  method: string;
  headers: Record<string, string>;
  path: string;
  provider: string;
};

/** Pick a format the device can actually record — forcing one produces an unplayable file. */
function pickMimeType(): { mimeType: string; extension: string } | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates: Array<[string, string]> = [
    ["video/webm;codecs=vp9", "webm"],
    ["video/webm;codecs=vp8", "webm"],
    ["video/webm", "webm"],
    ["video/mp4", "mp4"],
  ];
  for (const [mimeType, extension] of candidates) {
    if (MediaRecorder.isTypeSupported(mimeType)) return { mimeType, extension };
  }
  return null;
}

async function uploadBlob(item: QueuedUpload): Promise<string | null> {
  const size = item.blob.size;
  const res = await fetch(item.uploadUrl, {
    method: item.method || "PUT",
    headers: {
      ...item.headers,
      // Both Drive and Graph accept a single-shot ranged PUT for files this
      // small, which avoids implementing chunked resume for a 1 MB clip.
      "Content-Range": `bytes 0-${size - 1}/${size}`,
    },
    body: item.blob,
  });
  if (!res.ok) return null;
  try {
    const data = (await res.json()) as { id?: string };
    return data.id ?? null;
  } catch {
    return null;
  }
}

export function PackingCapture({
  orderId,
  riskLevel,
}: {
  orderId: string;
  riskLevel?: string | null;
}) {
  const [recording, setRecording] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [queued, setQueued] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  /** Push one queued clip. Returns true when it is done with. */
  const flushOne = useCallback(async (item: QueuedUpload): Promise<boolean> => {
    const fileId = await uploadBlob(item).catch(() => null);
    if (fileId) {
      await apiCall("capture.confirm", {
        method: "POST",
        body: JSON.stringify({
          captureId: item.captureId,
          providerFileId: fileId,
          sizeBytes: item.blob.size,
        }),
      });
      await dequeue(item.captureId);
      return true;
    }

    if (item.attempts + 1 >= MAX_ATTEMPTS) {
      await apiCall("capture.markFailed", {
        method: "POST",
        body: JSON.stringify({
          captureId: item.captureId,
          reason: "Upload failed after retries",
        }),
      }).catch(() => {});
      await dequeue(item.captureId);
      return true;
    }

    await recordAttempt(item);
    return false;
  }, []);

  const flushQueue = useCallback(async () => {
    const items = await pending();
    setQueued(items.length);
    if (items.length === 0) return;

    let remaining = 0;
    for (const item of items) {
      const done = await flushOne(item);
      if (!done) remaining++;
    }
    setQueued(remaining);
    if (remaining === 0) showToast("Packing video uploaded", "success");
  }, [flushOne]);

  // Anything stranded by a closed tab or a dead network gets another go.
  useEffect(() => {
    void flushQueue();
    const onOnline = () => void flushQueue();
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      stopStream();
    };
  }, [flushQueue, stopStream]);

  const finish = useCallback(async () => {
    const format = pickMimeType();
    const blob = new Blob(chunksRef.current, {
      type: format?.mimeType ?? "video/webm",
    });
    chunksRef.current = [];
    stopStream();

    if (blob.size === 0) {
      setError("Nothing was recorded. Try again.");
      return;
    }

    setUploading(true);
    setError("");
    try {
      const target = await apiCall<CreateUploadResult>("capture.createUpload", {
        method: "POST",
        body: JSON.stringify({
          orderId,
          mimeType: format?.mimeType ?? "video/webm",
          extension: format?.extension ?? "webm",
          sizeBytes: blob.size,
          durationMs: Date.now() - startedAtRef.current,
        }),
      });

      // Queue before uploading, so a failure mid-flight is recoverable rather
      // than lost.
      const item: QueuedUpload = {
        captureId: target.captureId,
        orderId,
        blob,
        uploadUrl: target.uploadUrl,
        method: target.method,
        headers: target.headers,
        createdAt: Date.now(),
        attempts: 0,
      };
      await enqueue(item);
      const done = await flushOne(item);
      if (done) {
        showToast("Packing video saved to your cloud storage", "success");
      } else {
        setQueued((n) => n + 1);
        showToast("Saved on this device — will upload when the network returns", "info");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not start the upload."
      );
    } finally {
      setUploading(false);
    }
  }, [orderId, flushOne, stopStream]);

  const stop = useCallback(() => {
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecording(false);
  }, []);

  const start = useCallback(async () => {
    setError("");
    const format = pickMimeType();
    if (!format) {
      setError("This browser cannot record video. Try Chrome on Android.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "environment",
          width: { ideal: 854 },
          height: { ideal: 480 },
          frameRate: { ideal: 24 },
        },
        // No audio: it doubles the file for nothing, and a packing bench
        // should not be recording conversations.
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;

      const recorder = new MediaRecorder(stream, {
        mimeType: format.mimeType,
        videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
      });
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => void finish();

      recorderRef.current = recorder;
      startedAtRef.current = Date.now();
      recorder.start();
      setRecording(true);
      setElapsed(0);
    } catch {
      setError("Camera permission is needed to record a packing video.");
    }
  }, [finish]);

  // Hard stop at the cap — nobody should be able to record a ten-minute clip
  // into the seller's storage quota by walking away.
  useEffect(() => {
    if (!recording) return;
    const tick = setInterval(() => {
      const ms = Date.now() - startedAtRef.current;
      setElapsed(ms);
      if (ms >= MAX_MS) stop();
    }, 200);
    return () => clearInterval(tick);
  }, [recording, stop]);

  const isRisky = riskLevel === "high" || riskLevel === "medium";
  const seconds = Math.floor(elapsed / 1000);

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-semibold text-foreground">
            Packing video
          </h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {isRisky
              ? "This order is flagged — a packing video is worth recording."
              : "Optional proof of what went into the parcel."}
          </p>
        </div>
        {queued > 0 && (
          <span className="flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-500">
            <AlertTriangle className="h-3 w-3" />
            {queued} waiting to upload
          </span>
        )}
      </div>

      {recording && (
        <div className="mt-3">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className="aspect-video w-full rounded-md bg-black object-cover"
          />
          <div className="mt-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-red-600">
              <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />
              {seconds}s / {MAX_MS / 1000}s
            </span>
          </div>
        </div>
      )}

      <div className="mt-3 flex items-center gap-2">
        {recording ? (
          <button
            onClick={stop}
            className="inline-flex h-9 items-center gap-2 rounded-md bg-red-600 px-4 text-xs font-medium text-white transition-colors hover:bg-red-700"
          >
            <Square className="h-3.5 w-3.5" />
            Stop and save
          </button>
        ) : (
          <button
            onClick={start}
            disabled={uploading}
            className={`inline-flex h-9 items-center gap-2 rounded-md px-4 text-xs font-medium transition-colors disabled:opacity-50 ${
              isRisky
                ? "bg-primary text-primary-foreground hover:bg-primary/90"
                : "border border-border text-foreground hover:bg-muted"
            }`}
          >
            {uploading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Uploading
              </>
            ) : (
              <>
                <Video className="h-3.5 w-3.5" />
                Record packing video
              </>
            )}
          </button>
        )}
      </div>

      {error && (
        <p className="mt-3 flex gap-1.5 text-[11px] text-destructive">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
}
