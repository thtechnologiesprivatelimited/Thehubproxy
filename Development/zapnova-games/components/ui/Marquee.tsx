"use client";

import { type CSSProperties } from "react";
import { useReducedMotion } from "@/lib/hooks";

/** Seamless scrolling ticker band. Two copies translate -50% for an infinite loop. */
export function Marquee({
  items,
  duration = 26,
  className = "",
}: {
  items: string[];
  duration?: number;
  className?: string;
}) {
  const reduced = useReducedMotion();

  const Row = () => (
    <div className="flex shrink-0 items-center gap-10 pr-10">
      {items.map((it, i) => (
        <span key={i} className="flex items-center gap-10">
          <span className="font-display text-lg font-semibold uppercase tracking-wide text-mist/85 md:text-2xl">
            {it}
          </span>
          <span className="text-electric">✦</span>
        </span>
      ))}
    </div>
  );

  return (
    <div
      className={`relative flex w-full overflow-hidden border-y border-white/10 bg-slate/50 py-4 md:py-5 ${className}`}
      aria-hidden
      style={{
        maskImage:
          "linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent)",
        WebkitMaskImage:
          "linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent)",
      }}
    >
      <div
        className={`flex w-max ${reduced ? "" : "animate-marquee"}`}
        style={{ "--marquee-duration": `${duration}s` } as CSSProperties}
      >
        <Row />
        <Row />
      </div>
    </div>
  );
}
