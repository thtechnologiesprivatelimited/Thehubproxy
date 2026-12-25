"use client";

import { motion } from "motion/react";

/** Minimal animated scroll indicator for the hero. */
export function ScrollCue({ className = "" }: { className?: string }) {
  return (
    <div
      className={`flex flex-col items-center gap-3 text-ash ${className}`}
      aria-hidden
    >
      <span className="kicker text-[0.58rem]">Scroll</span>
      <span className="relative h-12 w-px overflow-hidden bg-white/15">
        <motion.span
          className="absolute inset-x-0 top-0 h-4 bg-electric"
          animate={{ y: [-16, 48] }}
          transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
        />
      </span>
    </div>
  );
}
