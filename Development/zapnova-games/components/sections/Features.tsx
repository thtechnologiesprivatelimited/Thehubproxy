"use client";

import { Building2, Cog, Compass, Hammer, Leaf, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { FramedShot } from "@/components/ui/FramedShot";
import { GlassCard } from "@/components/ui/GlassCard";
import { HudLabel } from "@/components/ui/HudLabel";
import { RevealText, Reveal } from "@/components/ui/RevealText";
import { shots, type Shot } from "@/lib/assets";

const featured: { icon: LucideIcon; title: string; blurb: string; shot: Shot; wide?: boolean }[] = [
  {
    icon: Hammer,
    title: "Build",
    blurb: "Snap modular habitats, factories and power grids into a living colony.",
    shot: shots.buildSprawl,
    wide: true,
  },
  {
    icon: Compass,
    title: "Explore",
    blurb: "Send rovers past the map's edge and scan for what the signal hides.",
    shot: shots.discovery,
  },
];

const pillars: { icon: LucideIcon; title: string; blurb: string }[] = [
  { icon: Cog, title: "Automate", blurb: "Chain extractors to refineries and let production run itself." },
  { icon: Building2, title: "Expand", blurb: "Grow one beacon into a metropolis that reaches the mountains." },
  { icon: Leaf, title: "A Living World", blurb: "An alien ecology that reacts to everything you build." },
  { icon: Users, title: "Solo & Co-op", blurb: "Play the campaign alone, or terraform together online." },
];

function IconChip({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="glass flex h-11 w-11 items-center justify-center rounded-xl text-electric">
      <Icon className="h-5 w-5" />
    </span>
  );
}

/** Gameplay-pillars bento — the "at a glance" sandbox overview. */
export function Features() {
  return (
    <section
      id="features"
      className="relative w-full overflow-hidden bg-void py-28 md:py-40"
    >
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <HudLabel index="///">Core Systems</HudLabel>
        <RevealText
          as="h2"
          text="Master the Sandbox"
          className="text-chapter mt-5 font-display font-bold text-gradient"
        />
        <Reveal delay={0.12}>
          <p className="text-deck mt-5 max-w-2xl">
            Six systems, one living world. Every colony you raise is a machine
            you designed.
          </p>
        </Reveal>

        {/* featured image cells */}
        <div className="mt-12 grid gap-4 md:mt-16 md:grid-cols-3">
          {featured.map((f) => (
            <div
              key={f.title}
              className={`relative h-[42vh] min-h-[300px] ${f.wide ? "md:col-span-2" : ""}`}
            >
              <FramedShot
                shot={f.shot}
                sizes={f.wide ? "(max-width:768px) 100vw, 800px" : "(max-width:768px) 100vw, 420px"}
                className="grain h-full w-full"
              >
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void via-void/30 to-transparent" />
                <div className="absolute inset-x-0 bottom-0 p-6">
                  <IconChip icon={f.icon} />
                  <h3 className="mt-3 font-display text-2xl font-bold text-mist md:text-3xl">
                    {f.title}
                  </h3>
                  <p className="mt-1.5 max-w-sm text-sm text-mist/70">{f.blurb}</p>
                </div>
              </FramedShot>
            </div>
          ))}
        </div>

        {/* compact pillar cards */}
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {pillars.map((p, i) => (
            <Reveal key={p.title} delay={i * 0.06}>
              <GlassCard className="h-full p-6" tilt>
                <IconChip icon={p.icon} />
                <h3 className="mt-4 font-display text-lg font-bold text-mist">
                  {p.title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-mist/65">
                  {p.blurb}
                </p>
              </GlassCard>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
