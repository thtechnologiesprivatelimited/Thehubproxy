"use client";

import { HudLabel } from "@/components/ui/HudLabel";
import { RevealText, Reveal } from "@/components/ui/RevealText";
import { roadmap, type RoadmapPhase } from "@/lib/site";

function StatusDot({ status }: { status: RoadmapPhase["status"] }) {
  if (status === "done") {
    return (
      <span className="h-3 w-3 rounded-full bg-cyan shadow-[0_0_8px_rgba(0,255,213,0.7)]" />
    );
  }
  if (status === "active") {
    return (
      <span className="relative flex h-3 w-3">
        <span
          className="absolute inline-flex h-full w-full rounded-full bg-electric/60"
          style={{ animation: "pulse-ring 2s ease-out infinite" }}
        />
        <span className="relative h-3 w-3 rounded-full bg-electric" />
      </span>
    );
  }
  return <span className="h-3 w-3 rounded-full border border-white/30" />;
}

/** Early Access roadmap — HUD-styled 3-phase timeline. */
export function Roadmap() {
  return (
    <section
      id="roadmap"
      className="relative w-full overflow-hidden bg-slate py-28 md:py-40"
    >
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <HudLabel index="//">Roadmap</HudLabel>
        <RevealText
          as="h2"
          text="The Road to 1.0"
          className="text-chapter mt-5 font-display font-bold text-gradient"
        />
        <Reveal delay={0.12}>
          <p className="text-deck mt-5 max-w-2xl">
            From closed alpha to a living, breathing 1.0. Here's where the colony
            is headed.
          </p>
        </Reveal>

        <div className="relative mt-14 grid gap-6 md:grid-cols-3">
          {/* connecting rail (desktop) */}
          <div className="pointer-events-none absolute inset-x-0 top-[6px] hidden h-px bg-gradient-to-r from-cyan/40 via-electric/30 to-white/10 md:block" />

          {roadmap.map((phase, i) => (
            <Reveal key={phase.phase} delay={i * 0.1}>
              <div className="relative">
                <div className="flex items-center gap-3">
                  <StatusDot status={phase.status} />
                  <span className="kicker text-ash">{phase.phase}</span>
                </div>

                <div
                  className={`mt-5 rounded-2xl p-6 ${
                    phase.status === "active"
                      ? "glass-strong border border-electric/40 shadow-[0_0_44px_-18px_rgba(39,232,255,0.7)]"
                      : "glass border border-white/10"
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="font-display text-xl font-bold text-mist">
                      {phase.title}
                    </h3>
                    <span className="font-hud text-[0.6rem] tracking-widest text-electric">
                      {phase.when}
                    </span>
                  </div>

                  <ul className="mt-4 space-y-2.5">
                    {phase.items.map((it) => (
                      <li
                        key={it}
                        className="flex items-center gap-2.5 text-sm text-mist/70"
                      >
                        <span className="h-1 w-1 rounded-full bg-electric/70" />
                        {it}
                      </li>
                    ))}
                  </ul>

                  {phase.status === "active" ? (
                    <span className="mt-5 inline-block rounded-full bg-electric px-3 py-1 font-hud text-[0.55rem] tracking-widest text-void">
                      YOU ARE HERE
                    </span>
                  ) : null}
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
