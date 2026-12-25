"use client";

import { motion } from "motion/react";
import { Container } from "@/components/ui/Container";
import { Avatar } from "@/components/ui/Avatar";
import { StaggerChildren } from "@/components/animations/StaggerChildren";
import { FadeIn } from "@/components/animations/FadeIn";
import { TextReveal } from "@/components/animations/TextReveal";
import { scaleInUp } from "@/lib/animations";
import { collaborators } from "@/lib/data";

const featuredCollaborators = collaborators.slice(0, 6);

/* ═══════════════════════════════════════════════════════════════
   CARD CONFIG — per-collaborator styling & grid placement
   Colors tuned to blend with pink→purple page gradient
   ═══════════════════════════════════════════════════════════════ */
const cardConfig = [
  {
    // Elena Vasquez — UI Designer (purple)
    grid: "md:col-span-2",
    bg: "bg-[#8E5FB7]",
    border: "border-[#A77BC9]",
    ring: "ring-[#A77BC9]",
    dot: "bg-[#A77BC9]",
    glow: "bg-[#8E5FB7]",
    featured: true,
  },
  {
    // Studio North — Design Agency (soft violet)
    grid: "md:col-span-1",
    bg: "bg-[#7E5FB0]",
    border: "border-[#9A79C6]",
    ring: "ring-[#9A79C6]",
    dot: "bg-[#9A79C6]",
    glow: "bg-[#7E5FB0]",
    featured: false,
  },
  {
    // James Chen — Product Designer (deep lavender)
    grid: "md:col-span-1",
    bg: "bg-[#7C58A6]",
    border: "border-[#9773BE]",
    ring: "ring-[#9773BE]",
    dot: "bg-[#9773BE]",
    glow: "bg-[#7C58A6]",
    featured: false,
  },
  {
    // Pixel Craft — Creative Agency (muted rose)
    grid: "md:col-span-2",
    bg: "bg-[#B85C7A]",
    border: "border-[#D07B95]",
    ring: "ring-[#D07B95]",
    dot: "bg-[#D07B95]",
    glow: "bg-[#B85C7A]",
    featured: true,
  },
  {
    // Sarah Kim — UX Strategist (warm peach)
    grid: "md:col-span-1",
    bg: "bg-[#C97A5F]",
    border: "border-[#DEA08A]",
    ring: "ring-[#DEA08A]",
    dot: "bg-[#DEA08A]",
    glow: "bg-[#C97A5F]",
    featured: false,
  },
  {
    // Forge Labs — Dev Partner (purple-gray)
    grid: "md:col-span-2",
    bg: "bg-[#6F6A8A]",
    border: "border-[#8C88A6]",
    ring: "ring-[#8C88A6]",
    dot: "bg-[#8C88A6]",
    glow: "bg-[#6F6A8A]",
    featured: true,
  },
];

export function CollaboratorsSection() {
  return (
    <section id="collaborators" className="min-h-screen py-24 md:py-32 relative overflow-hidden flex flex-col justify-center">
      {/* Floating color blobs for depth */}
      <div className="absolute top-16 left-[8%] w-[300px] h-[300px] bg-[#FF9AB5] rounded-full blur-[120px] opacity-[0.35] pointer-events-none" />
      <div className="absolute top-1/3 right-[5%] w-[280px] h-[280px] bg-[#BFA3FF] rounded-full blur-[120px] opacity-[0.35] pointer-events-none" />
      <div className="absolute bottom-20 left-[15%] w-[260px] h-[260px] bg-[#FFB38A] rounded-full blur-[120px] opacity-[0.35] pointer-events-none" />

      <Container className="relative z-10">
        {/* Section header */}
        <div className="text-center mb-14 md:mb-18 max-w-3xl mx-auto">
          <TextReveal
            text="Great work rarely happens in isolation."
            as="h2"
            className="text-3xl md:text-4xl lg:text-5xl font-[family-name:var(--font-sansita)] text-white leading-[1.1] tracking-tight"
          />
          <FadeIn delay={0.15}>
            <p className="mt-5 text-lg text-white/60 leading-relaxed font-[family-name:var(--font-inter)]">
              Meet the people who make it possible.
            </p>
          </FadeIn>
        </div>

        {/* Bento grid */}
        <StaggerChildren className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-5">
          {featuredCollaborators.map((collab, index) => {
            const style = cardConfig[index];

            return (
              <motion.div
                key={collab.id}
                variants={scaleInUp}
                whileHover={{ y: -6, transition: { duration: 0.3, ease: [0.16, 1, 0.3, 1] } }}
                className={`group ${style.grid}`}
              >
                <div
                  className={`relative ${style.bg} ${style.border} border rounded-[22px] p-5 md:p-7 backdrop-blur-[14px] shadow-[0_10px_40px_rgba(0,0,0,0.15)] hover:shadow-[0_14px_50px_rgba(0,0,0,0.25)] transition-all duration-300 h-full overflow-hidden`}
                >
                  {/* Accent glow */}
                  <div className={`absolute -top-10 -right-10 w-36 h-36 ${style.glow} rounded-full blur-[60px] opacity-[0.35] group-hover:opacity-[0.55] transition-opacity duration-500 pointer-events-none`} />

                  {/* Top row: Avatar + Info */}
                  <div className="relative z-10 flex items-start gap-4">
                    <div className={`shrink-0 ring-2 ${style.ring} rounded-full p-0.5`}>
                      <Avatar name={collab.name} size="lg" />
                    </div>

                    <div className="min-w-0 flex-1">
                      <h4 className="text-base font-semibold text-white font-[family-name:var(--font-inter)] truncate">
                        {collab.name}
                      </h4>
                      <p className="text-sm text-white/70 font-[family-name:var(--font-inter)] truncate">
                        {collab.role}
                      </p>
                      <div className="flex items-center gap-1.5 mt-1.5">
                        <span className={`w-1.5 h-1.5 rounded-full ${style.dot}`} />
                        <span className="text-xs text-white/50 font-[family-name:var(--font-inter)]">
                          {collab.location}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Description */}
                  <p className={`relative z-10 mt-4 text-sm text-white/70 leading-relaxed font-[family-name:var(--font-inter)] ${style.featured ? "" : "line-clamp-2"}`}>
                    {collab.description}
                  </p>

                  {/* Specialty pills — glass style */}
                  <div className="relative z-10 flex flex-wrap gap-2 mt-4">
                    {collab.specialties.slice(0, style.featured ? 3 : 2).map((spec) => (
                      <span
                        key={spec}
                        className="text-[11px] px-2.5 py-1 rounded-full bg-white/[0.18] border border-white/25 backdrop-blur-sm text-white/90 font-medium font-[family-name:var(--font-inter)]"
                      >
                        {spec}
                      </span>
                    ))}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </StaggerChildren>

        {/* Transition line */}
        <FadeIn delay={0.4}>
          <p className="mt-16 text-center text-sm text-white/40 font-[family-name:var(--font-inter)] italic">
            Now you know our people. Here&apos;s our soul.
          </p>
        </FadeIn>
      </Container>
    </section>
  );
}
