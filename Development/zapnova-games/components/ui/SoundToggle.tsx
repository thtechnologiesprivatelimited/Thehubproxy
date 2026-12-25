"use client";

import { AnimatePresence, motion } from "motion/react";
import { useSite } from "@/components/providers/SiteProvider";

/** Fixed sound-ready toggle. Off by default; animated equalizer when on. */
export function SoundToggle() {
  const { soundOn, toggleSound, introDone } = useSite();

  return (
    <AnimatePresence>
      {introDone ? (
        <motion.button
          type="button"
          onClick={toggleSound}
          aria-pressed={soundOn}
          aria-label={soundOn ? "Mute ambience" : "Enable ambience"}
          data-cursor
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ delay: 0.4, duration: 0.6 }}
          className="glass fixed bottom-5 left-5 z-[80] flex h-11 items-center gap-3 rounded-full px-4 text-mist/90 transition-colors hover:text-mist"
        >
          <span className="flex h-4 items-end gap-[3px]">
            {[0, 1, 2, 3].map((i) => (
              <motion.span
                key={i}
                className="w-[2px] rounded-full bg-electric"
                animate={
                  soundOn
                    ? { height: ["30%", "100%", "45%", "80%", "30%"] }
                    : { height: "18%" }
                }
                transition={
                  soundOn
                    ? {
                        duration: 0.9 + i * 0.12,
                        repeat: Infinity,
                        ease: "easeInOut",
                      }
                    : { duration: 0.3 }
                }
                style={{ opacity: soundOn ? 1 : 0.4 }}
              />
            ))}
          </span>
          <span className="kicker text-[0.6rem]">
            {soundOn ? "Sound On" : "Sound Off"}
          </span>
        </motion.button>
      ) : null}
    </AnimatePresence>
  );
}
