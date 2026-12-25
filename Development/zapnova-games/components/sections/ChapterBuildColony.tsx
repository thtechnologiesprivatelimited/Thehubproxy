"use client";

import { useEffect, useRef } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { FramedShot } from "@/components/ui/FramedShot";
import { HudLabel } from "@/components/ui/HudLabel";
import { Reveal } from "@/components/ui/RevealText";
import { ChapterHeading, GhostIndex } from "./Chapter";
import { useReducedMotion } from "@/lib/hooks";
import { shots } from "@/lib/assets";
import { chapters } from "@/lib/site";

const meta = chapters[1];

const PANELS = [
  {
    shot: shots.buildNight,
    tag: "Grid Online",
    title: "Power the Night",
    desc: "Route energy across the colony and keep every module glowing.",
  },
  {
    shot: shots.buildSprawl,
    tag: "Expansion",
    title: "Claim the Plains",
    desc: "Turn rust-red desert into a settlement that stretches past the horizon.",
  },
  {
    shot: shots.buildLogistics,
    tag: "Logistics",
    title: "Automate Supply",
    desc: "Link extractors, factories and depots into one living network.",
  },
  {
    shot: shots.buildHabitat,
    tag: "Habitation",
    title: "Shelter Colonists",
    desc: "Raise habitats that turn a frontier outpost into a home.",
  },
];

const STATS = [
  { k: "Power", v: "+240", u: "MW" },
  { k: "Oxygen", v: "99.4", u: "%" },
  { k: "Colonists", v: "1,208", u: "" },
];

/** Faint blueprint HUD with animated resource-flow lines. */
function BlueprintOverlay() {
  return (
    <div className="pointer-events-none absolute inset-0">
      {/* grid */}
      <div
        className="absolute inset-0 opacity-[0.14]"
        style={{
          backgroundImage:
            "linear-gradient(rgba(39,232,255,0.5) 1px, transparent 1px), linear-gradient(90deg, rgba(39,232,255,0.5) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
          maskImage: "radial-gradient(80% 80% at 50% 50%, #000, transparent)",
        }}
      />
      {/* flow lines — non-scaling-stroke keeps width + dashes uniform even
         though the viewBox is stretched to fill the frame */}
      <svg
        className="absolute inset-0 h-full w-full"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        fill="none"
      >
        {["M10,78 L30,52 L52,60 L74,34 L92,18", "M52,60 L44,88"].map((d, i) => (
          <path
            key={i}
            d={d}
            stroke="var(--color-electric)"
            strokeWidth={1.4}
            strokeDasharray="7 6"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            opacity={0.7}
            style={{ animation: `flow-dash ${7 + i}s linear infinite` }}
          />
        ))}
      </svg>

      {/* node dots — real HTML circles so they stay perfectly round */}
      {[
        { x: 10, y: 78 },
        { x: 30, y: 52 },
        { x: 52, y: 60 },
        { x: 74, y: 34 },
        { x: 92, y: 18 },
        { x: 44, y: 88 },
      ].map((n, i) => (
        <span
          key={i}
          className="absolute -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${n.x}%`, top: `${n.y}%` }}
        >
          <span
            className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-cyan/50"
            style={{ animation: `pulse-ring 2.6s ease-out ${(i % 3) * 0.5}s infinite` }}
          />
          <span className="block h-2 w-2 rounded-full bg-cyan shadow-[0_0_10px_2px_rgba(0,255,213,0.55)]" />
        </span>
      ))}

      {/* readouts */}
      <div className="absolute left-5 top-5 font-hud text-[0.6rem] tracking-widest text-electric/80">
        POWER +240MW
      </div>
      <div className="absolute right-5 top-5 font-hud text-[0.6rem] tracking-widest text-cyan/80">
        O₂ STABLE
      </div>
      <div className="absolute bottom-5 left-5 flex items-center gap-2 font-hud text-[0.6rem] tracking-widest text-mist/70">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan" />
        LIVE COLONY GRID
      </div>
    </div>
  );
}

export function ChapterBuildColony() {
  const reduced = useReducedMotion();
  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  // Pinned horizontal scroll for the build gallery.
  useEffect(() => {
    if (reduced) return;
    const wrap = wrapRef.current;
    const track = trackRef.current;
    if (!wrap || !track) return;

    gsap.registerPlugin(ScrollTrigger);
    const ctx = gsap.context(() => {
      const distance = () => track.scrollWidth - wrap.clientWidth;
      gsap.to(track, {
        x: () => -distance(),
        ease: "none",
        scrollTrigger: {
          trigger: wrap,
          start: "top top",
          end: () => "+=" + distance(),
          scrub: 1,
          pin: true,
          anticipatePin: 1,
          invalidateOnRefresh: true,
        },
      });
    }, wrapRef);

    return () => ctx.revert();
  }, [reduced]);

  return (
    <section id={meta.id} className="relative w-full overflow-hidden bg-void">
      <GhostIndex value="02" className="-left-4 top-6 md:left-4 md:top-12" />

      {/* intro + blueprint feature */}
      <div className="relative mx-auto max-w-7xl px-5 pt-28 md:px-8 md:pt-40">
        <div className="grid items-end gap-10 md:grid-cols-[1.1fr_0.9fr]">
          <ChapterHeading meta={meta} />
          <Reveal delay={0.1} className="flex gap-4 md:justify-end">
            {STATS.map((s) => (
              <div
                key={s.k}
                className="glass rounded-2xl px-5 py-4 text-center"
              >
                <div className="font-hud text-2xl font-medium text-mist">
                  {s.v}
                  <span className="text-sm text-electric">{s.u}</span>
                </div>
                <div className="kicker mt-1 text-ash">{s.k}</div>
              </div>
            ))}
          </Reveal>
        </div>

        <div className="relative mt-12 h-[56vh] min-h-[360px] w-full md:mt-16 md:h-[62vh]">
          <FramedShot
            shot={shots.buildSprawl}
            parallax={8}
            sizes="(max-width: 768px) 100vw, 1200px"
            className="h-full w-full grain"
          >
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void/70 via-transparent to-void/30" />
            <BlueprintOverlay />
          </FramedShot>
        </div>
      </div>

      {/* horizontal-scroll gallery */}
      <div className="mt-20 md:mt-28">
        <div className="mx-auto max-w-7xl px-5 md:px-8">
          <HudLabel index="↔">Drag through the build log</HudLabel>
        </div>
        <div
          ref={wrapRef}
          className={
            reduced
              ? "no-scrollbar mt-6 w-full overflow-x-auto"
              : "relative mt-6 h-[100svh] overflow-hidden"
          }
        >
          <div
            ref={trackRef}
            className={
              reduced
                ? "flex gap-5 px-5 pb-6"
                : "flex h-full items-center gap-6 px-5 will-change-transform md:gap-10 md:px-16"
            }
            style={{ width: "max-content" }}
          >
            {PANELS.map((p, i) => (
              <article
                key={p.title}
                className="relative h-[56vh] w-[80vw] shrink-0 md:h-[64vh] md:w-[46vw]"
              >
                <FramedShot
                  shot={p.shot}
                  sizes="(max-width: 768px) 80vw, 46vw"
                  className="h-full w-full grain"
                >
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void via-void/20 to-transparent" />
                  <div className="absolute left-5 top-5">
                    <span className="glass rounded-full px-3 py-1 font-hud text-[0.6rem] tracking-widest text-electric">
                      {String(i + 1).padStart(2, "0")} · {p.tag}
                    </span>
                  </div>
                  <div className="absolute inset-x-0 bottom-0 p-6 md:p-8">
                    <h3 className="font-display text-2xl font-bold text-mist md:text-3xl">
                      {p.title}
                    </h3>
                    <p className="mt-2 max-w-sm text-sm text-mist/70">{p.desc}</p>
                  </div>
                </FramedShot>
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
