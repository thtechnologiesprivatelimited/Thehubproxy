"use client";

import { motion } from "motion/react";

interface Blob {
  tint: string;
  size: number;
  left: string;
  top: string;
  dur: number;
  dx: number;
  dy: number;
}

const BLOBS: Blob[] = [
  { tint: "rgba(181,138,166,0.22)", size: 60, left: "8%", top: "58%", dur: 26, dx: 40, dy: -20 },
  { tint: "rgba(197,106,62,0.20)", size: 52, left: "62%", top: "66%", dur: 32, dx: -50, dy: -14 },
  { tint: "rgba(138,92,255,0.16)", size: 46, left: "38%", top: "50%", dur: 38, dx: 30, dy: -30 },
  { tint: "rgba(39,232,255,0.10)", size: 40, left: "80%", top: "40%", dur: 30, dx: -30, dy: 24 },
];

/** Slow-drifting atmospheric haze built from blurred radial-gradient blobs. */
export function FogLayer({ className = "" }: { className?: string }) {
  return (
    <div
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}
      aria-hidden
    >
      {BLOBS.map((b, i) => (
        <motion.div
          key={i}
          className="absolute rounded-full blur-3xl"
          style={{
            width: `${b.size}vw`,
            height: `${b.size}vw`,
            left: b.left,
            top: b.top,
            background: `radial-gradient(circle at center, ${b.tint}, transparent 70%)`,
          }}
          animate={{ x: [0, b.dx, 0], y: [0, b.dy, 0] }}
          transition={{ duration: b.dur, repeat: Infinity, ease: "easeInOut" }}
        />
      ))}
    </div>
  );
}
