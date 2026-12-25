"use client";

import {
  motion,
  useMotionValue,
  useSpring,
  useTransform,
} from "motion/react";
import { type ReactNode } from "react";
import { useIsTouch, useReducedMotion } from "@/lib/hooks";

/** Floating glass panel with an animated border and subtle pointer tilt. */
export function GlassCard({
  children,
  className = "",
  tilt = true,
}: {
  children: ReactNode;
  className?: string;
  tilt?: boolean;
}) {
  // Call both hooks unconditionally — `||` would short-circuit and skip a hook
  // on touch devices, causing "rendered fewer hooks" crashes.
  const isTouch = useIsTouch();
  const reduced = useReducedMotion();
  const disabled = isTouch || reduced || !tilt;

  const mx = useMotionValue(0.5);
  const my = useMotionValue(0.5);
  const rotateX = useSpring(useTransform(my, [0, 1], [7, -7]), {
    stiffness: 150,
    damping: 16,
  });
  const rotateY = useSpring(useTransform(mx, [0, 1], [-7, 7]), {
    stiffness: 150,
    damping: 16,
  });

  return (
    <motion.div
      className={`glass group relative overflow-hidden rounded-[var(--radius-frame)] ${className}`}
      style={disabled ? undefined : { rotateX, rotateY, transformPerspective: 900 }}
      onMouseMove={
        disabled
          ? undefined
          : (e) => {
              const r = e.currentTarget.getBoundingClientRect();
              mx.set((e.clientX - r.left) / r.width);
              my.set((e.clientY - r.top) / r.height);
            }
      }
      onMouseLeave={
        disabled
          ? undefined
          : () => {
              mx.set(0.5);
              my.set(0.5);
            }
      }
    >
      {/* animated hairline glow border */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-[var(--radius-frame)] opacity-0 transition-opacity duration-500 group-hover:opacity-100"
        style={{
          boxShadow:
            "inset 0 0 0 1px rgba(39,232,255,0.35), 0 20px 60px -20px rgba(39,232,255,0.3)",
        }}
      />
      {children}
    </motion.div>
  );
}
