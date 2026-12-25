"use client";

import { useState } from "react";
import {
  AnimatePresence,
  motion,
  useMotionValueEvent,
  useScroll,
  useSpring,
} from "motion/react";
import { useSite } from "@/components/providers/SiteProvider";
import { useFps, useIsMobile } from "@/lib/hooks";

/** Persistent diegetic HUD — corner brackets, live FPS + status, scroll telemetry. */
export function HudFrame() {
  const { introDone } = useSite();
  const isMobile = useIsMobile();
  const fps = useFps();
  const { scrollYProgress } = useScroll();
  const barScaleY = useSpring(scrollYProgress, { stiffness: 120, damping: 30 });
  const [pct, setPct] = useState(0);
  useMotionValueEvent(scrollYProgress, "change", (v) =>
    setPct(Math.round(v * 100)),
  );

  if (isMobile) return null;

  const corners = [
    "left-4 top-4 border-l border-t",
    "right-4 top-4 border-r border-t",
    "left-4 bottom-4 border-l border-b",
    "right-4 bottom-4 border-r border-b",
  ];

  return (
    <AnimatePresence>
      {introDone ? (
        <motion.div
          className="pointer-events-none fixed inset-0 z-[65] hidden md:block"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.8, delay: 0.6 }}
          aria-hidden
        >
          {corners.map((c) => (
            <span
              key={c}
              className={`absolute h-6 w-6 border-electric/25 ${c}`}
            />
          ))}

          {/* status, kept clear of the nav */}
          <div className="absolute left-6 top-24 flex items-center gap-2 font-hud text-[0.6rem] tracking-[0.28em] text-cyan/70">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan shadow-[0_0_8px_rgba(0,255,213,0.8)]" />
            SYSTEM ONLINE
          </div>

          {/* live render telemetry */}
          <div className="absolute bottom-6 right-6 text-right font-hud text-[0.6rem] tracking-[0.28em] text-electric/70">
            <div>{fps} FPS</div>
            <div className="mt-1 text-ash">RENDER · OK</div>
          </div>

          {/* scroll progress rail */}
          <div className="absolute right-6 top-1/2 flex -translate-y-1/2 flex-col items-center gap-3">
            <span className="font-hud text-[0.55rem] tracking-widest text-ash">
              {pct}%
            </span>
            <span className="relative h-32 w-px overflow-hidden bg-white/12">
              <motion.span
                className="absolute inset-x-0 top-0 h-full origin-top bg-electric shadow-[0_0_8px_rgba(39,232,255,0.8)]"
                style={{ scaleY: barScaleY }}
              />
            </span>
            <span className="font-hud text-[0.5rem] tracking-[0.3em] text-ash [writing-mode:vertical-rl]">
              SCROLL
            </span>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
