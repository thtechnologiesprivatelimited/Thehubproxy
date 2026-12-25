"use client";

import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { FramedShot } from "@/components/ui/FramedShot";
import { ChapterHeading, GhostIndex } from "./Chapter";
import { shots, type Shot } from "@/lib/assets";
import { chapters } from "@/lib/site";

const meta = chapters[3];

const NODES: {
  shot: Shot;
  tag: string;
  label: string;
  desc: string;
  metric: string;
}[] = [
  {
    shot: shots.extractor,
    tag: "01",
    label: "Extract",
    desc: "Automated rigs pull raw ore from the crust.",
    metric: "+120 ore / min",
  },
  {
    shot: shots.refinery,
    tag: "02",
    label: "Refine",
    desc: "Processors smelt ore into usable alloys.",
    metric: "×2.4 yield",
  },
  {
    shot: shots.buildLogistics,
    tag: "03",
    label: "Distribute",
    desc: "Drone routes carry supply across the colony.",
    metric: "18 active routes",
  },
];

/** A flowing connector between two production nodes (rotates for mobile stack). */
function Connector() {
  return (
    <div className="flex rotate-90 items-center justify-center py-2 md:rotate-0 md:py-0">
      <svg
        viewBox="0 0 60 2"
        preserveAspectRatio="none"
        className="h-[2px] w-8 md:w-14"
        fill="none"
        aria-hidden
      >
        <line
          x1="0"
          y1="1"
          x2="60"
          y2="1"
          stroke="var(--color-electric)"
          strokeWidth="1.4"
          strokeDasharray="6 5"
          vectorEffect="non-scaling-stroke"
          opacity="0.85"
          style={{ animation: "flow-dash 1s linear infinite" }}
        />
      </svg>
      <ChevronRight className="-ml-1 h-4 w-4 text-electric" aria-hidden />
    </div>
  );
}

function Node({
  shot,
  tag,
  label,
  desc,
  metric,
}: {
  shot: Shot;
  tag: string;
  label: string;
  desc: ReactNode;
  metric: string;
}) {
  return (
    <FramedShot
      shot={shot}
      sizes="(max-width: 768px) 100vw, 400px"
      className="aspect-[4/3] w-full grain"
    >
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void via-void/25 to-transparent" />
      <span className="absolute left-4 top-4 rounded-full bg-void/60 px-3 py-1 font-hud text-[0.55rem] tracking-widest text-electric backdrop-blur">
        {tag}
      </span>
      <span className="absolute right-4 top-4 rounded-full bg-electric/15 px-3 py-1 font-hud text-[0.55rem] tracking-widest text-electric backdrop-blur">
        {metric}
      </span>
      <div className="absolute inset-x-0 bottom-0 p-5 md:p-6">
        <h3 className="font-display text-xl font-bold text-mist md:text-2xl">
          {label}
        </h3>
        <p className="mt-1.5 text-sm leading-relaxed text-mist/65">{desc}</p>
      </div>
    </FramedShot>
  );
}

/** Chapter 04 — Automation. A three-stage production chain. */
export function ChapterAutomation() {
  return (
    <section
      id={meta.id}
      className="relative w-full overflow-hidden bg-slate py-28 md:py-40"
    >
      <GhostIndex value="04" className="-left-4 top-6 md:left-6 md:top-16" />

      <div className="relative mx-auto max-w-7xl px-5 md:px-8">
        <ChapterHeading meta={meta} className="max-w-2xl" />

        <div className="mt-12 grid items-center gap-2 md:mt-16 md:grid-cols-[1fr_auto_1fr_auto_1fr]">
          <Node {...NODES[0]} />
          <Connector />
          <Node {...NODES[1]} />
          <Connector />
          <Node {...NODES[2]} />
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-center gap-x-10 gap-y-4 text-center">
          {[
            { k: "Throughput", v: "1.2k/min" },
            { k: "Power draw", v: "240 MW" },
            { k: "Uptime", v: "99.4%" },
          ].map((s) => (
            <div key={s.k}>
              <span className="font-hud text-lg text-electric">{s.v}</span>
              <span className="kicker ml-2 text-ash">{s.k}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
