"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { AnimatePresence, motion } from "motion/react";
import { Play, X } from "lucide-react";
import { BLUR, shots } from "@/lib/assets";
import { brand } from "@/lib/site";
import { useSite } from "@/components/providers/SiteProvider";

/** Fire from anywhere to open the trailer lightbox. */
export function openTrailer() {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("nova:trailer"));
}

export function TrailerModal() {
  const [open, setOpen] = useState(false);
  const { play } = useSite();

  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      play("whoosh");
    };
    window.addEventListener("nova:trailer", onOpen);
    return () => window.removeEventListener("nova:trailer", onOpen);
  }, [play]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    window.__lenis?.stop();
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      window.__lenis?.start();
      document.documentElement.style.overflow = "";
    };
  }, [open]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[120] grid place-items-center p-5"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4 }}
        >
          {/* backdrop */}
          <button
            aria-label="Close trailer"
            data-cursor
            onClick={() => {
              play("click");
              setOpen(false);
            }}
            className="glass-strong absolute inset-0 h-full w-full bg-void/70"
          />

          <motion.div
            className="relative z-10 w-full max-w-5xl"
            initial={{ scale: 0.92, y: 30, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={{ scale: 0.95, y: 20, opacity: 0 }}
            transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className="mb-4 flex items-end justify-between">
              <div>
                <p className="kicker text-ash">Official Reveal</p>
                <p className="mt-1 font-display text-lg font-semibold">
                  {brand.game} · Cinematic Trailer
                </p>
              </div>
              <button
                aria-label="Close"
                data-cursor
                onClick={() => {
                  play("click");
                  setOpen(false);
                }}
                className="glass flex h-11 w-11 items-center justify-center rounded-full text-mist/80 transition-colors hover:text-mist"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* 16:9 placeholder player */}
            <div className="relative aspect-video w-full overflow-hidden rounded-[var(--radius-frame)] border border-white/10 grain">
              <Image
                src={shots.heroHomeworld.src}
                alt=""
                fill
                sizes="90vw"
                placeholder="blur"
                blurDataURL={BLUR}
                className="object-cover opacity-40"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-void via-void/40 to-void/20" />
              {/* moving scanline */}
              <span className="pointer-events-none absolute inset-x-0 top-0 h-24 animate-scan bg-gradient-to-b from-electric/10 to-transparent" />

              <div className="absolute inset-0 flex flex-col items-center justify-center gap-5">
                <motion.button
                  data-cursor
                  aria-label="Play trailer"
                  className="glow-ring flex h-20 w-20 items-center justify-center rounded-full bg-electric/15 backdrop-blur"
                  whileHover={{ scale: 1.08 }}
                  whileTap={{ scale: 0.95 }}
                >
                  <Play className="ml-1 h-7 w-7 fill-electric text-electric" />
                </motion.button>
                <p className="kicker text-ash">Trailer dropping soon</p>
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
