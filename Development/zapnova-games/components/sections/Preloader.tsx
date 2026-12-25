"use client";

import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { NovaGlyph } from "@/components/ui/Logo";
import { useSite } from "@/components/providers/SiteProvider";
import { useReducedMotion } from "@/lib/hooks";

const LINES = [
  "Establishing uplink",
  "Calibrating orbital descent",
  "Scanning surface for life",
  "All systems nominal",
];

type Stage = "boot" | "reveal" | "gone";

/** Cinematic boot sequence that curtains up into the hero. */
export function Preloader() {
  const { finishIntro } = useSite();
  const reduced = useReducedMotion();
  const [count, setCount] = useState(0);
  const [stage, setStage] = useState<Stage>("boot");

  useEffect(() => {
    if (reduced) {
      finishIntro();
      setStage("gone");
      return;
    }

    const duration = 2000;
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / duration);
      // ease-out so the counter decelerates into 100
      const eased = 1 - Math.pow(1 - p, 3);
      setCount(Math.round(eased * 100));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    // Guaranteed completion — rAF can be throttled/paused when the tab isn't
    // foregrounded, so never gate the intro release on it alone.
    const done = window.setTimeout(() => {
      setCount(100);
      finishIntro();
      setStage("reveal");
    }, duration + 150);

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(done);
    };
  }, [reduced, finishIntro]);

  // Safety net: unmount even if the reveal's onAnimationComplete never fires.
  useEffect(() => {
    if (stage !== "reveal") return;
    const t = window.setTimeout(() => setStage("gone"), 1400);
    return () => window.clearTimeout(t);
  }, [stage]);

  if (stage === "gone") return null;

  const line = LINES[Math.min(LINES.length - 1, Math.floor((count / 100) * LINES.length))];

  return (
    <motion.div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-void"
      initial={{ y: 0 }}
      animate={stage === "reveal" ? { y: "-100%" } : { y: 0 }}
      transition={{ duration: 1.1, ease: [0.83, 0, 0.17, 1] }}
      onAnimationComplete={() => stage === "reveal" && setStage("gone")}
    >
      {/* center mark */}
      <motion.div
        className="flex flex-col items-center"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{
          opacity: stage === "reveal" ? 0 : 1,
          scale: 1,
        }}
        transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
      >
        <motion.div
          animate={{ rotate: 360 }}
          transition={{ duration: 18, repeat: Infinity, ease: "linear" }}
        >
          <NovaGlyph className="h-14 w-14 text-electric drop-shadow-[0_0_18px_rgba(39,232,255,0.6)]" />
        </motion.div>
        <p className="mt-6 font-display text-2xl font-bold tracking-[0.34em] text-mist">
          ZAPNOVA
        </p>
        <p className="kicker mt-2 text-ash">Games</p>
      </motion.div>

      {/* boot readout */}
      <div className="absolute inset-x-0 bottom-0 p-6 md:p-10">
        <div className="mx-auto flex max-w-6xl items-end justify-between gap-6">
          <p className="kicker text-ash">
            {line}
            <span className="ml-1 inline-block h-3 w-1.5 animate-pulse bg-electric align-middle" />
          </p>
          <p className="font-hud text-4xl font-medium tabular-nums text-mist md:text-6xl">
            {count}
            <span className="text-electric">%</span>
          </p>
        </div>
        <div className="mx-auto mt-4 h-px max-w-6xl bg-white/10">
          <motion.div
            className="h-full bg-electric shadow-[0_0_12px_rgba(39,232,255,0.9)]"
            style={{ width: `${count}%` }}
          />
        </div>
      </div>
    </motion.div>
  );
}
