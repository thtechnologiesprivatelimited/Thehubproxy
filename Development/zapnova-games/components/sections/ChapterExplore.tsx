"use client";

import { FramedShot } from "@/components/ui/FramedShot";
import { ImageCaption } from "@/components/ui/ImageCaption";
import { Reveal } from "@/components/ui/RevealText";
import { ChapterHeading, GhostIndex } from "./Chapter";
import { shots } from "@/lib/assets";
import { chapters } from "@/lib/site";

const meta = chapters[2];

const MARKERS = [
  { x: "30%", y: "44%", label: "Mineral Vein" },
  { x: "62%", y: "64%", label: "Anomaly" },
  { x: "48%", y: "28%", label: "Water Ice" },
];

function ScanMarker({ x, y, label }: { x: string; y: string; label: string }) {
  return (
    <div
      className="absolute -translate-x-1/2 -translate-y-1/2"
      style={{ left: x, top: y }}
    >
      <span className="relative flex h-3 w-3">
        <span
          className="absolute inline-flex h-full w-full rounded-full bg-electric/60"
          style={{ animation: "pulse-ring 2.4s ease-out infinite" }}
        />
        <span className="relative inline-flex h-3 w-3 rounded-full bg-electric" />
      </span>
      <span className="absolute left-5 top-1/2 hidden -translate-y-1/2 whitespace-nowrap font-hud text-[0.55rem] tracking-widest text-electric/90 md:inline">
        {label}
      </span>
    </div>
  );
}

/** Chapter 03 — Explore. Discovery landscape with a live surface scan. */
export function ChapterExplore() {
  return (
    <section
      id={meta.id}
      className="relative w-full overflow-hidden bg-void py-28 md:py-40"
    >
      <GhostIndex value="03" className="-right-4 top-6 md:right-8 md:top-16" />

      <div className="relative mx-auto max-w-7xl px-5 md:px-8">
        <div className="flex flex-col gap-8 md:flex-row md:items-end md:justify-between">
          <ChapterHeading meta={meta} className="max-w-2xl" />
          <Reveal delay={0.1} className="hidden max-w-xs md:block">
            <div className="glass rounded-2xl p-5">
              <div className="kicker text-electric/80">Field Log 07</div>
              <p className="mt-3 text-sm italic leading-relaxed text-mist/75">
                &ldquo;The dunes shift overnight. What we mapped yesterday is
                gone by dawn, and something keeps moving just past the
                scanners.&rdquo;
              </p>
            </div>
          </Reveal>
        </div>

        {/* discovery landscape with radar */}
        <div className="relative mt-10 h-[58vh] min-h-[380px] w-full md:mt-14 md:h-[70vh]">
          <FramedShot
            shot={shots.discovery}
            parallax={8}
            sizes="(max-width: 768px) 100vw, 1200px"
            className="h-full w-full grain"
          >
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void/60 to-transparent" />

            {/* radar reticle */}
            <div className="pointer-events-none absolute right-[7%] top-1/2 hidden aspect-square w-[40%] -translate-y-1/2 md:block">
              {[1, 0.66, 0.33].map((s, i) => (
                <span
                  key={i}
                  className="absolute inset-0 m-auto rounded-full border border-electric/25"
                  style={{ width: `${s * 100}%`, height: `${s * 100}%` }}
                />
              ))}
              <span
                className="animate-spin-slow absolute inset-0 rounded-full"
                style={{
                  background:
                    "conic-gradient(from 0deg, transparent 0deg, transparent 300deg, rgba(39,232,255,0.35) 360deg)",
                  animationDuration: "6s",
                  maskImage: "radial-gradient(circle, #000 55%, transparent 100%)",
                  WebkitMaskImage:
                    "radial-gradient(circle, #000 55%, transparent 100%)",
                }}
              />
              <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-electric/20" />
              <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-electric/20" />
            </div>

            {MARKERS.map((m) => (
              <ScanMarker key={m.label} {...m} />
            ))}

            <div className="absolute left-5 top-5 font-hud text-[0.6rem] tracking-widest text-electric/80">
              SCANNING SURFACE…
            </div>
          </FramedShot>
        </div>

        {/* staggered discovery duo */}
        <div className="mt-6 grid gap-6 md:mt-8 md:grid-cols-12">
          <div className="relative h-[40vh] md:col-span-7 md:h-[52vh]">
            <FramedShot
              shot={shots.uncharted}
              parallax={10}
              sizes="(max-width: 768px) 100vw, 720px"
              className="h-full w-full"
            >
              <ImageCaption
                eyebrow="Region"
                title="Uncharted Territory"
                desc="Crystalline mineral fields flag the richest deposits, if you can reach them."
              />
            </FramedShot>
          </div>
          <div className="relative h-[40vh] md:col-span-5 md:mt-16 md:h-[52vh]">
            <FramedShot
              shot={shots.flora}
              parallax={10}
              sizes="(max-width: 768px) 100vw, 520px"
              className="h-full w-full"
            >
              <ImageCaption
                eyebrow="Biome"
                title="Alien Flora"
                desc="A living ecology that reacts to your colony's every move."
              />
            </FramedShot>
          </div>
        </div>
      </div>
    </section>
  );
}
