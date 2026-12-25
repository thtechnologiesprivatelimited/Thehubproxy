"use client";

import { motion } from "motion/react";
import { Container } from "@/components/ui/Container";
import { StaggerChildren } from "@/components/animations/StaggerChildren";
import { FadeIn } from "@/components/animations/FadeIn";
import { TextReveal } from "@/components/animations/TextReveal";
import type { Variants } from "motion/react";
import { services } from "@/lib/data";

/* ── CSS-only mockup components ─────────────────────────────── */

function DesignDashboardMockup() {
  return (
    <div className="relative w-full max-w-[400px] ml-auto">
      <div className="rounded-2xl overflow-hidden border border-white/30 bg-white/20 backdrop-blur-sm shadow-xl shadow-black/5">
        {/* Title bar */}
        <div className="flex items-center gap-1.5 px-4 py-2.5 border-b border-white/25">
          <div className="w-2.5 h-2.5 rounded-full bg-red-400/90" />
          <div className="w-2.5 h-2.5 rounded-full bg-amber-400/90" />
          <div className="w-2.5 h-2.5 rounded-full bg-green-400/90" />
          <div className="ml-3 h-2.5 w-28 rounded-full bg-white/20" />
        </div>
        <div className="flex">
          {/* Sidebar */}
          <div className="w-12 shrink-0 py-3 flex flex-col items-center gap-3 border-r border-white/15 bg-white/10">
            {["bg-sky-400/60", "bg-amber-300/60", "bg-rose-400/50", "bg-white/25", "bg-white/20"].map((c, i) => (
              <div key={i} className={`w-6 h-6 rounded-lg ${c}`} />
            ))}
          </div>
          {/* Main */}
          <div className="flex-1 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="h-3 w-32 rounded-full bg-white/25" />
              <div className="h-3 w-16 rounded-full bg-sky-400/40" />
            </div>
            {/* Stats */}
            <div className="grid grid-cols-3 gap-2">
              {[
                { label: "Growth", val: "15.7%", color: "text-sky-600" },
                { label: "Revenue", val: "$31.6k", color: "text-vanta-800" },
                { label: "Users", val: "2.4K", color: "text-vanta-800" },
              ].map((s, i) => (
                <div key={i} className="p-2 rounded-xl bg-white/20">
                  <div className="text-[9px] text-vanta-500 font-[family-name:var(--font-inter)]">{s.label}</div>
                  <div className={`text-xs font-bold font-[family-name:var(--font-sansita)] ${s.color}`}>{s.val}</div>
                </div>
              ))}
            </div>
            {/* Wireframe */}
            <div className="space-y-2 pt-1">
              <div className="h-2.5 w-[85%] rounded-full bg-white/15" />
              <div className="h-2.5 w-[60%] rounded-full bg-white/[0.12]" />
              <div className="h-2.5 w-[72%] rounded-full bg-white/[0.13]" />
            </div>
            {/* Color palette */}
            <div className="flex gap-2 pt-1">
              {["bg-sky-400", "bg-amber-300", "bg-rose-400", "bg-emerald-400", "bg-violet-400"].map((c, i) => (
                <div key={i} className={`w-5 h-5 rounded-full ${c} opacity-75`} />
              ))}
            </div>
          </div>
        </div>
      </div>
      {/* Floating badge */}
      <div className="absolute -bottom-3 -left-3 bg-white/50 backdrop-blur-md border border-white/60 rounded-xl p-2.5 shadow-lg shadow-black/10 animate-float-slow">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-400 to-violet-400 flex items-center justify-center text-[10px] font-bold text-white">UI</div>
          <div>
            <div className="text-[10px] font-semibold text-vanta-900 font-[family-name:var(--font-inter)]">Design System</div>
            <div className="text-[9px] text-vanta-500 font-[family-name:var(--font-inter)]">48 components</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function WebAppMockup() {
  return (
    <div className="relative w-full max-w-[400px] mr-auto">
      <div className="rounded-2xl overflow-hidden border border-white/30 bg-white/20 backdrop-blur-sm shadow-xl shadow-black/5">
        {/* Browser chrome */}
        <div className="flex items-center gap-1.5 px-4 py-2.5 border-b border-white/25">
          <div className="w-2.5 h-2.5 rounded-full bg-red-400/90" />
          <div className="w-2.5 h-2.5 rounded-full bg-amber-400/90" />
          <div className="w-2.5 h-2.5 rounded-full bg-green-400/90" />
          <div className="ml-3 flex-1 h-5 rounded-lg bg-white/15 flex items-center px-2.5">
            <div className="h-1.5 w-32 rounded-full bg-white/25" />
          </div>
        </div>
        <div className="p-4 space-y-3">
          {/* Stats */}
          <div className="grid grid-cols-3 gap-2">
            {[
              { label: "Requests", val: "1.2M", change: "+24%" },
              { label: "Latency", val: "42ms", change: "-18%" },
              { label: "Uptime", val: "99.9%", change: "Stable" },
            ].map((s, i) => (
              <div key={i} className="p-2.5 rounded-xl bg-white/20">
                <div className="text-[9px] text-vanta-500 font-[family-name:var(--font-inter)]">{s.label}</div>
                <div className={`text-xs font-bold font-[family-name:var(--font-sansita)] ${i === 0 ? "text-sky-600" : "text-vanta-800"}`}>{s.val}</div>
                <div className="text-[9px] text-emerald-600 font-[family-name:var(--font-inter)]">{s.change}</div>
              </div>
            ))}
          </div>
          {/* Chart */}
          <div className="p-3 rounded-xl bg-white/10">
            <svg viewBox="0 0 300 60" className="w-full h-14">
              <defs>
                <linearGradient id="svcChartGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#7cc2ff" stopOpacity="0.45" />
                  <stop offset="100%" stopColor="#7cc2ff" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d="M0 45 Q40 40 80 30 T160 20 T240 25 T300 10" fill="none" stroke="#7cc2ff" strokeWidth="2.5" />
              <path d="M0 45 Q40 40 80 30 T160 20 T240 25 T300 10 V60 H0 Z" fill="url(#svcChartGrad)" />
            </svg>
          </div>
          {/* Table rows */}
          <div className="space-y-1.5">
            {[0.9, 0.7, 0.5].map((o, i) => (
              <div key={i} className="flex items-center gap-2 py-1.5 px-2.5 rounded-lg bg-white/10">
                <div className="w-1.5 h-1.5 rounded-full bg-sky-400" style={{ opacity: o }} />
                <div className="h-2 rounded-full bg-white/15 flex-1" style={{ maxWidth: `${65 + i * 10}%` }} />
                <div className="h-2 w-10 rounded-full bg-white/10" />
              </div>
            ))}
          </div>
        </div>
      </div>
      {/* Floating badge */}
      <div className="absolute -top-3 -right-3 bg-white/50 backdrop-blur-md border border-white/60 rounded-xl p-2.5 shadow-lg shadow-black/10 animate-float" style={{ animationDelay: "1.5s" }}>
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-400 to-emerald-400 flex items-center justify-center">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></svg>
          </div>
          <div>
            <div className="text-[10px] font-semibold text-vanta-900 font-[family-name:var(--font-inter)]">TypeScript</div>
            <div className="text-[9px] text-vanta-500 font-[family-name:var(--font-inter)]">Full-stack</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function MobileAppMockup() {
  return (
    <div className="flex justify-center py-2">
      <div
        className="relative w-[130px] rounded-[22px] border border-white/30 overflow-hidden bg-white/20 backdrop-blur-sm shadow-lg shadow-black/10"
        style={{ aspectRatio: "9/19", transform: "rotate(-4deg)" }}
      >
        {/* Notch */}
        <div className="flex justify-center pt-2">
          <div className="w-14 h-3.5 rounded-full bg-black/30" />
        </div>
        <div className="p-3 space-y-2.5 mt-1">
          <div className="flex items-center justify-between">
            <div className="h-2 w-12 rounded-full bg-white/25" />
            <div className="w-4 h-4 rounded-full bg-amber-300/50" />
          </div>
          {/* Card */}
          <div className="p-2 rounded-xl bg-sky-400/25 border border-sky-400/30">
            <div className="h-1.5 w-10 rounded-full bg-sky-400/50 mb-1.5" />
            <div className="text-[8px] font-bold font-[family-name:var(--font-sansita)] text-sky-600">$2,840</div>
          </div>
          {/* List items */}
          {[0.8, 0.6, 0.5].map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <div className="w-5 h-5 rounded-lg shrink-0 bg-white/15" />
              <div className="flex-1 space-y-1">
                <div className="h-1.5 w-[80%] rounded-full" style={{ background: `rgba(255,255,255,${o * 0.2})` }} />
                <div className="h-1 w-[55%] rounded-full" style={{ background: `rgba(255,255,255,${o * 0.14})` }} />
              </div>
            </div>
          ))}
          {/* Nav */}
          <div className="flex justify-around pt-2">
            {["bg-amber-300/70", "bg-white/25", "bg-white/25", "bg-white/25"].map((c, i) => (
              <div key={i} className={`w-4 h-4 rounded-lg ${c}`} />
            ))}
          </div>
        </div>
        {/* FAB */}
        <div className="absolute bottom-5 right-3 w-7 h-7 rounded-full bg-gradient-to-br from-rose-400 to-amber-400 flex items-center justify-center text-white text-xs font-bold shadow-md shadow-rose-500/30">+</div>
      </div>
    </div>
  );
}

function MVPAppMockup() {
  return (
    <div className="relative flex justify-end items-end h-full pr-2 pb-2">
      <div className="relative">
        <div
          className="w-[160px] rounded-xl border border-white/30 overflow-hidden bg-white/20 backdrop-blur-sm shadow-lg shadow-black/5"
          style={{ aspectRatio: "9/14" }}
        >
          <div className="p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="h-2 w-14 rounded-full bg-emerald-400/50" />
              <div className="flex gap-1">
                <div className="h-1.5 w-6 rounded-full bg-white/20" />
                <div className="h-1.5 w-6 rounded-full bg-white/20" />
              </div>
            </div>
            <div className="space-y-1.5 pt-1">
              <div className="h-2.5 w-[80%] rounded-full bg-white/20" />
              <div className="h-2 w-[60%] rounded-full bg-white/15" />
            </div>
            <div className="h-5 w-16 rounded-lg bg-gradient-to-r from-emerald-400/70 to-emerald-500/70" />
            <div className="space-y-2 pt-1">
              {["Accomplishment", "Board Point", "Client Engagement"].map((label, i) => (
                <div key={i} className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-white/[0.12]">
                  <div className="w-3 h-3 rounded-sm bg-amber-300/50 shrink-0" />
                  <div className="text-[7px] text-vanta-500 font-[family-name:var(--font-inter)]">{label}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="absolute -top-2 -right-3 bg-white/50 backdrop-blur-md border border-white/60 rounded-lg p-1.5 shadow-md animate-float-slow" style={{ animationDelay: "2s" }}>
          <div className="flex items-center gap-1">
            <div className="w-4 h-4 rounded-sm bg-emerald-500 flex items-center justify-center text-[7px] font-bold text-white">
              MVP
            </div>
            <span className="text-[8px] text-vanta-700 font-[family-name:var(--font-inter)]">Live</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Mockup lookup ──────────────────────────────────────────── */
const mockupMap: Record<string, React.FC> = {
  "product-design": DesignDashboardMockup,
  "web-development": WebAppMockup,
  "mobile-apps": MobileAppMockup,
  "startup-mvp": MVPAppMockup,
};

/* ── Extended service metadata ──────────────────────────────── */
const servicesMeta: Record<string, { techLabel: string; techList: string[]; ctaLabel: string }> = {
  "product-design": {
    techLabel: "Technologies",
    techList: ["UX Research", "Wireframing", "UI Design", "Design Systems", "Prototyping"],
    ctaLabel: "View design projects",
  },
  "web-development": {
    techLabel: "Technologies",
    techList: ["React / Next.js", "TypeScript", "API Development", "Cloud Infrastructure"],
    ctaLabel: "View web projects",
  },
  "mobile-apps": {
    techLabel: "Technologies",
    techList: ["React / Next.js", "Flutter", "React Native", "iOS & Android", "Backend integrations"],
    ctaLabel: "Explore apps",
  },
  "startup-mvp": {
    techLabel: "Includes",
    techList: ["Product Strategy", "Rapid Prototyping", "MVP Development", "Launch Support"],
    ctaLabel: "Explore apps",
  },
};

/* ── Main Section ───────────────────────────────────────────── */
export function ServicesSection() {
  return (
    <section id="services" className="min-h-screen py-24 md:py-32 relative overflow-hidden flex flex-col justify-center">
      {/* Decorative blobs */}
      <div className="absolute top-20 right-[10%] w-[400px] h-[400px] bg-white/5 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-20 left-[5%] w-[300px] h-[300px] bg-white/5 rounded-full blur-[100px] pointer-events-none" />

      <Container className="relative z-10">
        {/* Heading */}
        <div className="text-center mb-16 md:mb-20 max-w-3xl mx-auto">
          <TextReveal
            text="What we help you build"
            as="h2"
            className="text-3xl md:text-4xl lg:text-5xl text-vanta-950 leading-[1.1] tracking-tight"
          />
          <FadeIn delay={0.3}>
            <p className="mt-6 text-lg text-vanta-500 leading-relaxed font-[family-name:var(--font-inter)]">
              We&apos;re designers who code and engineers who obsess over pixels. Here&apos;s what that looks like in practice.
            </p>
          </FadeIn>
        </div>

        {/* Bento grid */}
        <StaggerChildren className="grid md:grid-cols-2 gap-6">
          {services.map((service, index) => {
            const isFull = service.id === "product-design" || service.id === "web-development";
            const isReversed = service.id === "web-development";
            const Mockup = mockupMap[service.id];
            const meta = servicesMeta[service.id];

            // Alternate slide directions: even from left, odd from right
            const cardVariant: Variants = index % 2 === 0 ? {
              hidden: { opacity: 0, x: -80, scale: 0.9, rotateY: 5 },
              visible: { opacity: 1, x: 0, scale: 1, rotateY: 0, transition: { duration: 0.9, ease: [0.16, 1, 0.3, 1] } },
            } : {
              hidden: { opacity: 0, x: 80, scale: 0.9, rotateY: -5 },
              visible: { opacity: 1, x: 0, scale: 1, rotateY: 0, transition: { duration: 0.9, ease: [0.16, 1, 0.3, 1] } },
            };

            return (
              <motion.div
                key={service.id}
                variants={cardVariant}
                className={isFull ? "md:col-span-2" : "md:col-span-1"}
                style={{ perspective: "1000px" }}
              >
                <div className="h-full rounded-[1.5rem] bg-white/40 backdrop-blur-md border border-white/40 shadow-lg shadow-black/10 p-6 md:p-8 transition-all duration-300 hover:bg-white/50 hover:border-white/50 hover:shadow-xl hover:shadow-white/[0.15] group overflow-hidden">
                  <div
                    className={`flex gap-6 ${
                      isFull
                        ? isReversed
                          ? "flex-col md:flex-row-reverse"
                          : "flex-col md:flex-row"
                        : "flex-col"
                    }`}
                  >
                    {/* Text side */}
                    <div className={`${isFull ? "md:w-[48%]" : "w-full"} flex flex-col justify-center`}>
                      <h3
                        className={`${
                          isFull ? "text-2xl md:text-3xl" : "text-xl md:text-2xl"
                        } font-[family-name:var(--font-sansita)] text-vanta-950 mb-3 leading-tight`}
                      >
                        {service.title}
                      </h3>
                      <p className="text-sm text-vanta-700 leading-relaxed mb-5 font-[family-name:var(--font-inter)]">
                        {service.description}
                      </p>

                      {/* Tech list */}
                      <div className="mb-6">
                        <div className="text-xs font-semibold text-vanta-950 mb-3 font-[family-name:var(--font-inter)] tracking-wide">
                          {meta.techLabel}
                        </div>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                          {meta.techList.map((item) => (
                            <div
                              key={item}
                              className="flex items-center gap-2 text-sm text-vanta-500 group-hover:text-vanta-700 transition-colors font-[family-name:var(--font-inter)]"
                            >
                              <div className="w-1.5 h-1.5 rounded-full bg-sky-500 shrink-0" />
                              {item}
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* CTA */}
                      <div>
                        <a
                          href="#work"
                          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-medium bg-sky-500/15 border border-sky-500/30 text-sky-600 hover:bg-sky-500/25 hover:border-sky-500/40 transition-all duration-300 font-[family-name:var(--font-inter)] group/cta"
                        >
                          {meta.ctaLabel}
                          <span className="transition-transform duration-300 group-hover/cta:translate-x-1">&rarr;</span>
                        </a>
                      </div>
                    </div>

                    {/* Mockup side — focus reveal */}
                    <motion.div
                      className={`${isFull ? "md:w-[52%]" : "w-full"} flex items-center justify-center min-h-[200px]`}
                      variants={{
                        hidden: { opacity: 0, scale: 0.85, filter: "blur(4px)" },
                        visible: { opacity: 1, scale: 1, filter: "blur(0px)", transition: { duration: 0.8, delay: 0.2, ease: [0.16, 1, 0.3, 1] } },
                      }}
                    >
                      {Mockup && <Mockup />}
                    </motion.div>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </StaggerChildren>

        {/* Transition text */}
        <FadeIn delay={0.3}>
          <p className="mt-16 text-center text-sm text-vanta-400 font-[family-name:var(--font-inter)] italic">
            Don&apos;t take our word for it — here&apos;s the proof.
          </p>
        </FadeIn>
      </Container>
    </section>
  );
}