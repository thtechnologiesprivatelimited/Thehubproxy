"use client";

import {
  motion,
  useScroll,
  useSpring,
  useTransform,
  useVelocity,
} from "motion/react";
import { useReducedMotion } from "@/lib/hooks";

/**
 * Global CRT layer: faint scanlines + vignette, a slow scan sweep, and
 * chromatic-aberration edges that flare on fast scroll. Fixed + pointer-events
 * none, so it never affects layout (and never breaks the GSAP pin).
 */
export function ScanlineOverlay() {
  const reduced = useReducedMotion();
  const { scrollY } = useScroll();
  const velocity = useVelocity(scrollY);
  const smooth = useSpring(velocity, { stiffness: 250, damping: 50 });
  const aberration = useTransform(smooth, (v) => Math.min(0.5, Math.abs(v) / 4000));

  return (
    <div className="pointer-events-none fixed inset-0 z-[55]" aria-hidden>
      <div className="scanlines-bg absolute inset-0 opacity-40" />
      <div
        className="absolute inset-0"
        style={{ boxShadow: "inset 0 0 200px rgba(0,0,0,0.55)" }}
      />
      {reduced ? null : (
        <>
          <motion.div
            className="absolute inset-y-0 left-0 w-24 bg-gradient-to-r from-magenta/40 to-transparent mix-blend-screen"
            style={{ opacity: aberration }}
          />
          <motion.div
            className="absolute inset-y-0 right-0 w-24 bg-gradient-to-l from-electric/40 to-transparent mix-blend-screen"
            style={{ opacity: aberration }}
          />
        </>
      )}
    </div>
  );
}
