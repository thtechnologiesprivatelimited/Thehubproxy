"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { motion } from "motion/react";
import { BLUR, shots } from "@/lib/assets";
import { useReducedMotion } from "@/lib/hooks";

// A cohesive montage of real frames — the hero "trailer" loop.
const FRAMES = [shots.heroHomeworld, shots.buildSprawl, shots.dusk, shots.discovery];
const HOLD_MS = 5000;

/** Crossfading, slowly-zooming background loop so the hero scene feels alive. */
export function HeroBackdrop() {
  const reduced = useReducedMotion();
  const [i, setI] = useState(0);

  useEffect(() => {
    if (reduced) return;
    // setInterval (not rAF) so the loop advances even in background tabs.
    const id = window.setInterval(
      () => setI((p) => (p + 1) % FRAMES.length),
      HOLD_MS,
    );
    return () => window.clearInterval(id);
  }, [reduced]);

  const frames = reduced ? FRAMES.slice(0, 1) : FRAMES;

  return (
    <div className="absolute inset-0">
      {frames.map((f, idx) => (
        <motion.div
          key={f.src}
          className="absolute inset-0"
          initial={false}
          animate={{ opacity: idx === i ? 1 : 0 }}
          transition={{ duration: 1.4, ease: "easeInOut" }}
        >
          <motion.div
            className="absolute inset-0"
            animate={reduced ? undefined : { scale: idx === i ? 1.08 : 1 }}
            transition={{ duration: (HOLD_MS + 1600) / 1000, ease: "linear" }}
          >
            <Image
              src={f.src}
              alt={f.alt}
              fill
              priority={idx === 0}
              sizes="100vw"
              quality={85}
              placeholder="blur"
              blurDataURL={BLUR}
              className="object-cover"
            />
          </motion.div>
        </motion.div>
      ))}
    </div>
  );
}
