"use client";

import { motion } from "motion/react";
import { EASE, inView, lineReveal, stagger } from "@/lib/animations";
import type { ReactNode } from "react";

type Tag = "h1" | "h2" | "h3" | "p" | "span";

/** Word-by-word mask reveal for headlines. Each word rises from a clip. */
export function RevealText({
  text,
  as = "h2",
  className = "",
  delay = 0,
  stagger: staggerAmount = 0.055,
}: {
  text: string;
  as?: Tag;
  className?: string;
  delay?: number;
  stagger?: number;
}) {
  // motion.<tag> — narrow the union without fighting the types.
  const MotionTag = motion[as] as typeof motion.h2;
  const words = text.split(" ");

  return (
    <MotionTag
      className={className}
      initial="hidden"
      whileInView="show"
      viewport={inView}
      variants={stagger(staggerAmount, delay)}
      aria-label={text}
    >
      {words.map((word, i) => (
        <span
          key={`${word}-${i}`}
          aria-hidden
          className="inline-flex overflow-hidden pb-[0.12em] align-top"
        >
          <motion.span variants={lineReveal} className="inline-block">
            {word}
            {i < words.length - 1 ? " " : ""}
          </motion.span>
        </span>
      ))}
    </MotionTag>
  );
}

/** Simple rise-and-fade wrapper for blocks (paragraphs, button rows, media). */
export function Reveal({
  children,
  className = "",
  delay = 0,
  y = 40,
  once = true,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
  y?: number;
  once?: boolean;
}) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once, margin: "0px 0px -18% 0px" }}
      transition={{ duration: 0.9, ease: EASE.cinematic, delay }}
    >
      {children}
    </motion.div>
  );
}
