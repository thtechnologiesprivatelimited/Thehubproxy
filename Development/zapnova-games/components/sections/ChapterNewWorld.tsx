"use client";

import { FramedShot } from "@/components/ui/FramedShot";
import { HudLabel } from "@/components/ui/HudLabel";
import { RevealText, Reveal } from "@/components/ui/RevealText";
import { GhostIndex } from "./Chapter";
import { shots } from "@/lib/assets";
import { chapters } from "@/lib/site";

const meta = chapters[0];

/** Chapter 01 — a massive cinematic reveal of the untouched world. */
export function ChapterNewWorld() {
  return (
    <section
      id={meta.id}
      className="relative w-full overflow-hidden bg-void py-28 md:py-40"
    >
      <GhostIndex value="01" className="-right-4 top-6 md:right-6 md:top-12" />

      <div className="relative mx-auto max-w-7xl px-5 md:px-8">
        {/* cinematic image with a punchy title overlay */}
        <div className="relative h-[62vh] min-h-[420px] w-full md:h-[80vh]">
          <FramedShot
            shot={shots.arrival}
            parallax={10}
            sizes="(max-width: 768px) 100vw, 1200px"
            className="h-full w-full grain"
          >
            <span className="pointer-events-none absolute inset-x-0 top-0 h-44 animate-scan bg-gradient-to-b from-electric/15 to-transparent" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void via-void/45 to-transparent" />

            {/* HUD */}
            <div className="pointer-events-none absolute left-5 top-5 h-8 w-8 border-l border-t border-electric/40" />
            <div className="pointer-events-none absolute right-5 top-5 h-8 w-8 border-r border-t border-electric/40" />
            <div className="pointer-events-none absolute right-5 top-16 font-hud text-[0.6rem] tracking-widest text-electric/70">
              LAT −14.207 · LON 88.913
            </div>

            <div className="absolute inset-x-0 bottom-0 p-6 md:p-10">
              <HudLabel index={meta.index}>{meta.kicker}</HudLabel>
              <RevealText
                as="h2"
                text={meta.title}
                className="text-chapter mt-4 font-display font-bold text-gradient text-glow-cyan"
              />
              {meta.deck ? (
                <Reveal delay={0.1}>
                  <p className="text-deck mt-4 max-w-xl">{meta.deck}</p>
                </Reveal>
              ) : null}
            </div>
          </FramedShot>
        </div>

        {/* body + surface telemetry band */}
        <div className="mt-8 grid gap-8 md:mt-12 md:grid-cols-12 md:items-start">
          <Reveal className="md:col-span-7">
            <p className="text-body max-w-2xl">{meta.body}</p>
          </Reveal>
          {meta.readouts?.length ? (
            <Reveal delay={0.1} className="md:col-span-5">
              <div className="glass rounded-2xl p-5">
                <div className="kicker text-ash">Surface Telemetry</div>
                <div className="mt-4 space-y-3">
                  {meta.readouts.map((r) => (
                    <div
                      key={r.k}
                      className="flex items-baseline justify-between border-b border-white/5 pb-3 last:border-0 last:pb-0"
                    >
                      <span className="text-sm text-mist/70">{r.k}</span>
                      <span className="font-hud text-base text-electric">
                        {r.v}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </Reveal>
          ) : null}
        </div>
      </div>
    </section>
  );
}
