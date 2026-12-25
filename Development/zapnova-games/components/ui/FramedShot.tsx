"use client";

import { useRef, type ReactNode } from "react";
import Image from "next/image";
import { motion, useScroll, useTransform } from "motion/react";
import { BLUR, type Shot } from "@/lib/assets";
import { useReducedMotion } from "@/lib/hooks";

/**
 * A cinematic image frame: scale/opacity reveal on enter, optional scroll
 * parallax (image is oversized so it never gaps), glowing edge on hover.
 */
export function FramedShot({
  shot,
  sizes = "100vw",
  className = "",
  imgClassName = "",
  parallax = 0,
  priority = false,
  quality,
  cursorLabel = "VIEW",
  children,
}: {
  shot: Shot;
  sizes?: string;
  className?: string;
  imgClassName?: string;
  parallax?: number;
  priority?: boolean;
  quality?: number;
  cursorLabel?: string;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const useParallax = parallax > 0 && !reduced;

  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ["start end", "end start"],
  });
  const y = useTransform(
    scrollYProgress,
    [0, 1],
    [`-${parallax}%`, `${parallax}%`],
  );

  return (
    <div
      ref={ref}
      data-cursor-label={cursorLabel}
      className={`group relative overflow-hidden rounded-[var(--radius-frame)] border border-white/10 ${className}`}
    >
      <motion.div
        className={`absolute inset-x-0 ${useParallax ? "-inset-y-[14%]" : "inset-y-0"}`}
        style={useParallax ? { y } : undefined}
        initial={{ opacity: 0, scale: 1.14 }}
        whileInView={{ opacity: 1, scale: 1 }}
        viewport={{ once: true, margin: "0px 0px -12% 0px" }}
        transition={{ duration: 1.4, ease: [0.16, 1, 0.3, 1] }}
      >
        <Image
          src={shot.src}
          alt={shot.alt}
          fill
          sizes={sizes}
          priority={priority}
          quality={quality}
          placeholder="blur"
          blurDataURL={BLUR}
          className={`object-cover ${imgClassName}`}
        />
      </motion.div>

      {/* hover glow edge */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-[var(--radius-frame)] opacity-0 transition-opacity duration-500 group-hover:opacity-100"
        style={{
          boxShadow:
            "inset 0 0 0 1px rgba(39,232,255,0.4), 0 30px 80px -30px rgba(39,232,255,0.35)",
        }}
      />
      {/* hover chromatic-aberration edges */}
      <span className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-magenta/40 to-transparent opacity-0 mix-blend-screen transition-opacity duration-200 group-hover:opacity-100" />
      <span className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-electric/40 to-transparent opacity-0 mix-blend-screen transition-opacity duration-200 group-hover:opacity-100" />
      {children}
    </div>
  );
}
