"use client";

import { motion } from "motion/react";

/* ── Main Hero Section ───────────────────────────────────────── */
export function HeroSection() {
  return (
    <section className="relative min-h-screen overflow-hidden">
      {/* ── Cloud shapes ─────────────────────────────────────── */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        {/* Large cloud — left mid */}
        <div className="cloud cloud-1 absolute top-[18%] -left-[5%] opacity-35 animate-drift" />
        {/* Medium cloud — right top */}
        <div className="cloud cloud-2 absolute top-[8%] right-[5%] opacity-30 animate-drift-reverse" />
        {/* Small cloud — left bottom */}
        <div className="cloud cloud-3 absolute bottom-[22%] left-[12%] opacity-25 animate-drift" style={{ animationDelay: "5s" }} />
        {/* Tiny cloud — right bottom */}
        <div className="cloud cloud-2 absolute bottom-[12%] right-[10%] opacity-20 animate-drift-reverse" style={{ animationDelay: "8s" }} />
        {/* Extra cloud — left bottom */}
        <div className="cloud cloud-1 absolute bottom-[5%] -left-[8%] opacity-15 animate-drift" style={{ animationDelay: "3s" }} />
      </div>

      {/* ── Content ──────────────────────────────────────────── */}
      <div className="relative z-30 flex flex-col items-center justify-center min-h-screen px-6">

        {/* ── Center Content ────────────────────────────────── */}
        <div className="text-center relative max-w-4xl mx-auto pt-20 md:pt-32">
          <motion.h1
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="text-3xl sm:text-5xl md:text-7xl lg:text-[5.5rem] xl:text-[7rem] font-[family-name:var(--font-sansita)] font-bold text-white leading-[1.05] tracking-tight"
            style={{ textShadow: "0 2px 20px rgba(0,0,0,0.15)" }}
          >
            We build{" "}
            <span className="inline-block">
              digital{" "}
              <span className="text-amber-300">products</span>
            </span>{" "}
            that people love
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.5, ease: [0.16, 1, 0.3, 1] }}
            className="mt-6 md:mt-8 text-base md:text-lg text-white/60 max-w-xl mx-auto leading-relaxed font-[family-name:var(--font-inter)]"
          >
            We partner with ambitious brands and startups to design and build web apps, SaaS platforms, and mobile experiences.
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.7, ease: [0.16, 1, 0.3, 1] }}
            className="mt-8 md:mt-10 flex flex-col sm:flex-row items-center justify-center gap-4"
          >
            {/* Primary CTA */}
            <a
              href="#contact"
              className="inline-flex items-center gap-3 bg-white text-vanta-950 pl-7 pr-2 py-2 rounded-full text-sm font-medium hover:bg-white/90 transition-all duration-300 shadow-lg shadow-black/15 hover:shadow-xl hover:shadow-black/20 font-[family-name:var(--font-inter)] group"
            >
              Get Started
              <span className="w-9 h-9 rounded-full bg-vanta-950/10 flex items-center justify-center group-hover:bg-vanta-950/20 transition-colors">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="rotate-[-45deg]"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>
              </span>
            </a>
            <a
              href="#work"
              className="text-sm font-medium text-white/60 hover:text-white transition-colors font-[family-name:var(--font-inter)]"
            >
              Learn more
            </a>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
