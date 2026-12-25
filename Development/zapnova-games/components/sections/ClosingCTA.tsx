"use client";

import { motion } from "motion/react";
import { Check, Rocket, Users } from "lucide-react";
import { Starfield } from "@/components/scene/Starfield";
import { FogLayer } from "@/components/scene/FogLayer";
import { FramedShot } from "@/components/ui/FramedShot";
import { GlowButton } from "@/components/ui/GlowButton";
import { HudLabel } from "@/components/ui/HudLabel";
import { RevealText, Reveal } from "@/components/ui/RevealText";
import { scrollToId } from "@/lib/scroll";
import { shots } from "@/lib/assets";
import { closing, links, platforms, wishlistCount } from "@/lib/site";

/** Chapter 06 — the ending: a powerful call to action. */
export function ClosingCTA() {
  return (
    <section
      id="wishlist"
      className="relative w-full overflow-hidden bg-void py-28 md:py-44"
    >
      <div className="absolute inset-0 opacity-60">
        <Starfield density={0.6} parallax={false} />
      </div>
      <FogLayer />
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(70% 55% at 50% 45%, rgba(39,232,255,0.10), transparent 70%)",
        }}
      />

      <div className="relative z-10 mx-auto grid max-w-7xl items-center gap-14 px-5 md:grid-cols-2 md:px-8">
        <div>
          <HudLabel index="06">Chapter Six · The Future</HudLabel>
          <RevealText
            as="h2"
            text="The Future Is Yours To Build."
            className="text-chapter mt-5 font-display font-bold text-gradient text-glow-cyan"
          />
          <Reveal delay={0.12}>
            <p className="text-deck mt-5 max-w-md">
              One small colony today. A thriving human world tomorrow.
            </p>
          </Reveal>
          <Reveal delay={0.18}>
            <p className="text-body mt-4 max-w-md">
              Nova Origin lands in Early Access soon. Wishlist now and you&rsquo;ll
              be first through the airlock when the frontier opens.
            </p>
          </Reveal>

          <Reveal delay={0.24}>
            <ul className="mt-8 grid max-w-md grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
              {closing.features.map((f) => (
                <li
                  key={f}
                  className="flex items-center gap-2.5 text-sm text-mist/75"
                >
                  <Check className="h-4 w-4 shrink-0 text-cyan" />
                  {f}
                </li>
              ))}
            </ul>
          </Reveal>

          <Reveal delay={0.32} className="mt-9 flex flex-wrap gap-4">
            <GlowButton
              href={links.steam}
              onClick={() => scrollToId(links.steam)}
              cursorLabel="WISHLIST"
              icon={<Rocket className="h-4 w-4 fill-void" />}
            >
              Wishlist on Steam
            </GlowButton>
            <GlowButton
              variant="ghost"
              href={links.discord}
              cursorLabel="JOIN"
              icon={<Users className="h-4 w-4" />}
            >
              Join Community
            </GlowButton>
          </Reveal>

          <Reveal delay={0.4}>
            <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3 text-xs text-ash">
              <span className="max-w-xs">{closing.microcopy}</span>
              <span className="flex items-center gap-2">
                {closing.platforms.map((p) => (
                  <span
                    key={p}
                    className="rounded-full border border-white/10 px-2.5 py-1 font-hud text-[0.55rem] tracking-widest text-mist/70"
                  >
                    {p}
                  </span>
                ))}
              </span>
            </div>
          </Reveal>
        </div>

        {/* floating mascot */}
        <div className="relative mx-auto aspect-[4/5] w-full max-w-sm">
          {[0, 1].map((i) => (
            <span
              key={i}
              className="absolute left-1/2 top-1/2 h-2/3 w-2/3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-electric/30"
              style={{ animation: `pulse-ring ${3.4}s ease-out ${i * 1.7}s infinite` }}
            />
          ))}
          <motion.div
            className="relative h-full w-full"
            animate={{ y: [0, -16, 0] }}
            transition={{ duration: 7, repeat: Infinity, ease: "easeInOut" }}
          >
            <FramedShot
              shot={shots.mascot}
              sizes="(max-width: 768px) 90vw, 400px"
              className="h-full w-full grain"
              imgClassName="object-center"
            >
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void/60 to-transparent" />
            </FramedShot>
          </motion.div>
        </div>
      </div>

      {/* platforms + wishlist social proof */}
      <div className="relative z-10 mx-auto mt-16 max-w-7xl px-5 md:mt-20 md:px-8">
        <Reveal>
          <div className="flex flex-col items-start justify-between gap-6 rounded-2xl border border-white/10 bg-slate/40 p-6 md:flex-row md:items-center">
            <div>
              <div className="kicker text-ash">Coming to</div>
              <div className="mt-3 flex flex-wrap gap-2.5">
                {platforms.map((p) => (
                  <span
                    key={p}
                    className="glass rounded-full px-4 py-2 text-sm text-mist/85"
                  >
                    {p}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="h-2 w-2 animate-pulse rounded-full bg-cyan shadow-[0_0_8px_rgba(0,255,213,0.8)]" />
              <span className="font-hud text-sm text-mist">
                <span className="text-electric">{wishlistCount}</span> players
                have wishlisted
              </span>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

