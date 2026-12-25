"use client";

import { useRef } from "react";
import Image from "next/image";
import { motion, useScroll, useTransform } from "motion/react";
import { FramedShot } from "@/components/ui/FramedShot";
import { HudLabel } from "@/components/ui/HudLabel";
import { ImageCaption } from "@/components/ui/ImageCaption";
import { RevealText, Reveal } from "@/components/ui/RevealText";
import { GhostIndex } from "./Chapter";
import { useReducedMotion } from "@/lib/hooks";
import { BLUR, shots } from "@/lib/assets";
import { chapters } from "@/lib/site";

const meta = chapters[4];

const STRIP = [
  {
    shot: shots.expandDay,
    eyebrow: "District 01",
    title: "The Gardens",
    stat: "4,200 colonists",
  },
  {
    shot: shots.bioluminescent,
    eyebrow: "District 02",
    title: "The Glow Quarter",
    stat: "120 structures",
  },
  {
    shot: shots.dusk,
    eyebrow: "District 03",
    title: "The Overlook",
    stat: "+680 MW grid",
  },
];

/** Chapter 05 — Expand. A monumental full-bleed metropolis that zooms on scroll. */
export function ChapterExpand() {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ["start start", "end end"],
  });
  const scale = useTransform(scrollYProgress, [0, 1], [1, 1.22]);
  const textY = useTransform(scrollYProgress, [0, 1], ["0%", "-24%"]);

  return (
    <section id={meta.id} className="relative w-full bg-void">
      {/* tall track drives the sticky zoom */}
      <div ref={ref} className="relative h-[190vh]">
        <div className="grain sticky top-0 h-[100svh] overflow-hidden">
          <motion.div
            className="absolute inset-0"
            style={reduced ? undefined : { scale }}
          >
            <Image
              src={shots.metropolis.src}
              alt={shots.metropolis.alt}
              fill
              sizes="100vw"
              quality={90}
              placeholder="blur"
              blurDataURL={BLUR}
              className="object-cover"
            />
          </motion.div>
          <div className="absolute inset-0 bg-gradient-to-t from-void/85 via-void/5 to-void/45" />
          <div
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(58% 48% at 50% 50%, rgba(5,5,5,0.55), transparent 72%)",
            }}
          />

          <GhostIndex
            value="05"
            className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
          />

          <motion.div
            className="relative z-10 mx-auto flex h-full max-w-7xl flex-col items-center justify-center px-5 text-center"
            style={reduced ? undefined : { y: textY }}
          >
            <HudLabel index={meta.index} align="center">
              {meta.kicker}
            </HudLabel>
            <RevealText
              as="h2"
              text="A City Beneath an Alien Sky"
              className="mt-5 max-w-5xl text-[clamp(3.1rem,8.5vw,8.5rem)] font-display font-bold leading-[0.9] tracking-tight text-gradient text-glow-cyan"
            />
            <Reveal delay={0.15}>
              <p className="text-deck mx-auto mt-6 max-w-2xl">{meta.body}</p>
            </Reveal>
          </motion.div>
        </div>
      </div>

      {/* scale gallery */}
      <div className="mx-auto max-w-7xl px-5 pb-24 md:px-8 md:pb-32">
        <div className="grid gap-5 md:grid-cols-3">
          {STRIP.map((s) => (
            <div key={s.title} className="relative h-[38vh] md:h-[46vh]">
              <FramedShot
                shot={s.shot}
                parallax={6}
                sizes="(max-width: 768px) 100vw, 420px"
                className="h-full w-full grain"
              >
                <ImageCaption
                  eyebrow={s.eyebrow}
                  title={s.title}
                  desc={
                    <span className="font-hud text-electric">{s.stat}</span>
                  }
                />
              </FramedShot>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
