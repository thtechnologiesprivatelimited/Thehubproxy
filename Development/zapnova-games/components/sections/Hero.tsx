"use client";

import { useRef } from "react";
import { motion, useScroll, useTransform } from "motion/react";
import { ArrowDown, Play } from "lucide-react";
import { Starfield } from "@/components/scene/Starfield";
import { FogLayer } from "@/components/scene/FogLayer";
import { ParticleField } from "@/components/scene/ParticleField";
import { HeroBackdrop } from "./HeroBackdrop";
import { GlowButton } from "@/components/ui/GlowButton";
import { ScrollCue } from "@/components/ui/ScrollCue";
import { HudLabel } from "@/components/ui/HudLabel";
import { openTrailer } from "@/components/ui/TrailerModal";
import { scrollToId } from "@/lib/scroll";
import { useSite } from "@/components/providers/SiteProvider";
import { useReducedMotion } from "@/lib/hooks";
import { lineReveal, stagger } from "@/lib/animations";
import { brand, hero } from "@/lib/site";

export function Hero() {
  const { introDone } = useSite();
  const reduced = useReducedMotion();
  const ref = useRef<HTMLElement>(null);

  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ["start start", "end start"],
  });
  const bgY = useTransform(scrollYProgress, [0, 1], ["0%", "16%"]);
  const bgScale = useTransform(scrollYProgress, [0, 1], [1, 1.12]);
  const contentY = useTransform(scrollYProgress, [0, 1], ["0%", "38%"]);
  const contentOpacity = useTransform(scrollYProgress, [0, 0.7], [1, 0]);

  return (
    <section
      ref={ref}
      id="top"
      className="grain relative h-[100svh] min-h-[640px] w-full overflow-hidden"
    >
      {/* key art background with scroll parallax + slow camera drift */}
      <motion.div
        className="absolute inset-0"
        style={reduced ? undefined : { y: bgY, scale: bgScale }}
      >
        <HeroBackdrop />
      </motion.div>

      {/* contrast + vignette */}
      <div className="absolute inset-0 bg-gradient-to-b from-void/70 via-void/20 to-void" />
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(125% 90% at 50% 15%, transparent 34%, rgba(5,5,5,0.82) 100%)",
        }}
      />

      {/* left legibility scrim so the headline always sits on darker ground */}
      <div className="absolute inset-0 bg-gradient-to-r from-void/95 via-void/45 to-transparent" />

      {/* stars + haze */}
      <div className="absolute inset-0 opacity-70 mix-blend-screen">
        <Starfield density={0.8} />
      </div>
      <FogLayer />
      <ParticleField count={22} />

      {/* content */}
      <motion.div
        className="relative z-30 mx-auto flex h-full max-w-7xl flex-col justify-center px-5 md:px-8"
        style={reduced ? undefined : { y: contentY, opacity: contentOpacity }}
      >
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={introDone ? { opacity: 1, y: 0 } : undefined}
          transition={{ delay: 0.3, duration: 0.8 }}
        >
          <HudLabel>{hero.eyebrow}</HudLabel>
        </motion.div>

        <div className="relative mt-5">
          <span
            aria-hidden
            className="pointer-events-none absolute -inset-x-6 -inset-y-3 rounded-[44px] bg-void/35 blur-2xl"
          />
          <motion.h1
            className="text-hero relative font-display font-bold"
            initial="hidden"
            animate={introDone ? "show" : "hidden"}
            variants={stagger(0.12, 0.35)}
            aria-label={brand.game}
          >
            {["NOVA", "ORIGIN"].map((word) => (
              <span
                key={word}
                className="block overflow-hidden pb-[0.08em]"
                aria-hidden
              >
                <motion.span variants={lineReveal} className="block">
                  <span className="text-hero-clip inline-block">{word}</span>
                </motion.span>
              </span>
            ))}
          </motion.h1>
        </div>

        <motion.p
          className="mt-6 max-w-xl font-display text-xl font-medium text-mist md:text-3xl [text-shadow:0_2px_18px_rgba(0,0,0,0.75)]"
          initial={{ opacity: 0, y: 20 }}
          animate={introDone ? { opacity: 1, y: 0 } : undefined}
          transition={{ delay: 0.9, duration: 0.8 }}
        >
          {brand.tagline}
        </motion.p>

        <motion.p
          className="text-body mt-5 max-w-lg text-mist/85 [text-shadow:0_1px_14px_rgba(0,0,0,0.8)]"
          initial={{ opacity: 0, y: 20 }}
          animate={introDone ? { opacity: 1, y: 0 } : undefined}
          transition={{ delay: 1.0, duration: 0.8 }}
        >
          {hero.descriptor}
        </motion.p>

        <motion.div
          className="mt-8 flex flex-wrap items-center gap-4"
          initial={{ opacity: 0, y: 20 }}
          animate={introDone ? { opacity: 1, y: 0 } : undefined}
          transition={{ delay: 1.15, duration: 0.8 }}
        >
          <GlowButton
            onClick={openTrailer}
            cursorLabel="PLAY"
            icon={<Play className="h-4 w-4 fill-void" />}
          >
            Watch Trailer
          </GlowButton>
          <GlowButton
            variant="ghost"
            onClick={() => scrollToId("chapter-01")}
            cursorLabel="SCROLL"
            icon={<ArrowDown className="h-4 w-4" />}
          >
            Explore Colony
          </GlowButton>
        </motion.div>

        <motion.div
          className="mt-8 flex flex-wrap items-center gap-2.5"
          initial={{ opacity: 0, y: 16 }}
          animate={introDone ? { opacity: 1, y: 0 } : undefined}
          transition={{ delay: 1.3, duration: 0.8 }}
        >
          {hero.tags.map((t) => (
            <span
              key={t}
              className="glass rounded-full px-3.5 py-1.5 font-hud text-[0.6rem] uppercase tracking-[0.2em] text-mist/80"
            >
              {t}
            </span>
          ))}
        </motion.div>
      </motion.div>

      <motion.div
        className="absolute bottom-6 left-1/2 z-30 -translate-x-1/2"
        initial={{ opacity: 0 }}
        animate={introDone ? { opacity: 1 } : undefined}
        transition={{ delay: 1.5, duration: 0.8 }}
      >
        <ScrollCue />
      </motion.div>
    </section>
  );
}
