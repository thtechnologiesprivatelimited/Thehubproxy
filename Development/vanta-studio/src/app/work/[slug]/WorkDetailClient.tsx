"use client";

import { motion, AnimatePresence } from "motion/react";
import Image from "next/image";
import Link from "next/link";
import { useState, useEffect } from "react";
import { caseStudyDetails } from "@/lib/data";
import { Container } from "@/components/ui/Container";
import { EXPO_OUT } from "@/lib/animations";

/* ── Tech stack icon map ──────────────────────────────────────── */
const techIcons: Record<string, string> = {
  "Flutter": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/flutter/flutter-original.svg",
  "Firebase": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/firebase/firebase-plain.svg",
  "React": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/react/react-original.svg",
  "Tailwind CSS": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/tailwindcss/tailwindcss-original.svg",
  "Next.js": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/nextjs/nextjs-original.svg",
  "TypeScript": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/typescript/typescript-original.svg",
  "Node.js": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/nodejs/nodejs-original.svg",
  "Google Maps API": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/google/google-original.svg",
  "Google Maps": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/google/google-original.svg",
  "Razorpay": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/javascript/javascript-original.svg",
  "Hono": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/javascript/javascript-original.svg",
  "tRPC": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/typescript/typescript-original.svg",
  "Neon PostgreSQL": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/postgresql/postgresql-original.svg",
  "Drizzle ORM": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/postgresql/postgresql-original.svg",
  "Cloudflare Workers": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/cloudflare/cloudflare-original.svg",
  "Upstash Redis": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/redis/redis-original.svg",
  "Inngest": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/nodejs/nodejs-original.svg",
  "Dart": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/dart/dart-original.svg",
  "Riverpod": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/flutter/flutter-original.svg",
  "Stripe": "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/javascript/javascript-original.svg",
};

/* ── Phone mockup images per project ──────────────────────────── */
const projectPhoneImages: Record<string, string[]> = {
  stepzsync: [
    "/images/case-studies/stepzsync-4.jpg",
    "/images/case-studies/stepzsync-3.jpg",
    "/images/case-studies/stepzsync-5.jpg",
  ],
  vehicleduniya: [
    "/images/case-studies/vehicleduniya.jpg",
    "/images/case-studies/vehicleduniya-2.jpg",
    "/images/case-studies/vehicleduniya-3.jpg",
  ],
  izumi: [
    "/images/case-studies/izumi.jpg",
    "/images/case-studies/izumi-2.jpg",
    "/images/case-studies/izumi-3.jpg",
  ],
  minzo: [
    "/images/case-studies/minzo.jpg",
    "/images/case-studies/minzo-2.jpg",
    "/images/case-studies/minzo-3.jpg",
  ],
  paykit: [
    "/images/case-studies/paykit.png",
    "/images/case-studies/paykit-2.png",
    "/images/case-studies/paykit-3.png",
  ],
};

/* ── Phone frame component ────────────────────────────────────── */
function PhoneFrame({
  src,
  alt,
  size = "lg",
  rotate,
  delay,
  cycleImages,
  cycleInterval = 3500,
  alwaysShow = false,
}: {
  src: string;
  alt: string;
  size?: "sm" | "lg";
  rotate?: number;
  delay?: number;
  cycleImages?: string[];
  cycleInterval?: number;
  alwaysShow?: boolean;
}) {
  const [index, setIndex] = useState(0);
  const images = cycleImages && cycleImages.length > 1 ? cycleImages : null;

  useEffect(() => {
    if (!images) return;
    const timer = setInterval(() => {
      setIndex((prev) => (prev + 1) % images.length);
    }, cycleInterval);
    return () => clearInterval(timer);
  }, [images, cycleInterval]);

  const isLg = size === "lg";
  const hideClass = !isLg && !alwaysShow ? "hidden md:block" : "";

  return (
    <motion.div
      className={`relative ${isLg ? "w-[180px] md:w-[220px] lg:w-[260px]" : "w-[130px] md:w-[160px] lg:w-[190px]"} rounded-[2rem] bg-slate-950 p-[3px] shadow-2xl ${isLg ? "z-10" : ""} ${hideClass}`}
      style={{
        boxShadow: isLg
          ? "0 40px 80px -16px rgba(0,0,0,0.15), 0 20px 40px -8px rgba(0,0,0,0.1)"
          : "0 25px 50px -12px rgba(0,0,0,0.12)",
        transform: rotate ? `rotate(${rotate}deg)` : undefined,
      }}
      initial={{ opacity: 0, y: 40, scale: 0.95 }}
      animate={{ opacity: isLg ? 1 : 0.9, y: 0, scale: 1 }}
      transition={{ duration: 0.8, delay: delay ?? 0.3, ease: EXPO_OUT }}
    >
      {/* Notch */}
      <div className={`absolute top-0 left-1/2 -translate-x-1/2 ${isLg ? "w-20 h-[16px]" : "w-14 h-[14px]"} bg-slate-950 ${isLg ? "rounded-b-xl" : "rounded-b-lg"} z-20 flex items-center justify-center gap-2`}>
        <div className="w-1.5 h-1.5 rounded-full bg-slate-700" />
        <div className={`${isLg ? "w-7" : "w-5"} h-[3px] rounded-full bg-slate-700`} />
      </div>
      {/* Screen */}
      <div className={`${isLg ? "rounded-[1.8rem]" : "rounded-[1.6rem]"} overflow-hidden relative aspect-[9/19.5]`}>
        {images ? (
          <AnimatePresence mode="popLayout">
            <motion.div
              key={index}
              className="absolute inset-0"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.6 }}
            >
              <Image
                src={images[index]}
                alt={`${alt} screen ${index + 1}`}
                fill
                className="object-cover object-top"
                sizes={isLg ? "260px" : "190px"}
              />
            </motion.div>
          </AnimatePresence>
        ) : (
          <Image
            src={src}
            alt={alt}
            fill
            className="object-cover object-top"
            sizes={isLg ? "260px" : "190px"}
          />
        )}
      </div>
      {/* Home indicator */}
      <div className="absolute bottom-[5px] left-1/2 -translate-x-1/2 w-12 h-[3.5px] rounded-full bg-slate-600 z-20" />
    </motion.div>
  );
}

/* ── Browser frame component (for web projects like Drazzel) ──── */
function BrowserFrame({ src, alt, color }: { src: string; alt: string; color: string }) {
  return (
    <motion.div
      className="w-full max-w-5xl mx-auto rounded-xl md:rounded-2xl overflow-hidden bg-white border border-vanta-200"
      style={{ boxShadow: "0 40px 80px -16px rgba(0,0,0,0.08), 0 20px 40px -8px rgba(0,0,0,0.05)" }}
      initial={{ opacity: 0, y: 40, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.8, delay: 0.3, ease: EXPO_OUT }}
    >
      {/* Title bar */}
      <div className="flex items-center gap-2 px-4 py-3 bg-vanta-50 border-b border-vanta-100">
        <div className="flex items-center gap-1.5">
          <div className="w-3 h-3 rounded-full bg-red-400/80" />
          <div className="w-3 h-3 rounded-full bg-amber-400/80" />
          <div className="w-3 h-3 rounded-full bg-green-400/80" />
        </div>
        <div className="ml-3 flex-1 h-6 bg-vanta-100 rounded-md max-w-sm flex items-center px-3">
          <span className="text-[10px] text-vanta-400 font-[family-name:var(--font-inter)]">drazzel.com</span>
        </div>
      </div>
      {/* Content */}
      <div className="relative aspect-[16/9]" style={{ backgroundColor: color }}>
        <Image
          src={src}
          alt={alt}
          fill
          className="object-cover object-top"
          sizes="100vw"
          priority
        />
      </div>
    </motion.div>
  );
}

const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "hello@vantastudio.com";

export default function WorkDetailClient({ slug }: { slug: string }) {
  const project = caseStudyDetails.find((p) => p.slug === slug);
  const isMobileProject = !!projectPhoneImages[slug];
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  // Close lightbox on Escape key
  useEffect(() => {
    if (lightboxIndex === null) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setLightboxIndex(null);
      else if (e.key === "ArrowRight" && lightboxIndex !== null && lightboxIndex < (project?.gallery.length ?? 0) - 1)
        setLightboxIndex(lightboxIndex + 1);
      else if (e.key === "ArrowLeft" && lightboxIndex !== null && lightboxIndex > 0)
        setLightboxIndex(lightboxIndex - 1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxIndex, project?.gallery.length]);

  if (!project) {
    return (
      <div className="min-h-screen bg-sky-50 flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-4xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-4">
            Project not found
          </h1>
          <Link
            href="/"
            className="text-sm text-vanta-400 hover:text-vanta-700 transition-colors font-[family-name:var(--font-inter)]"
          >
            &larr; Back to home
          </Link>
        </div>
      </div>
    );
  }

  const nextProject = project.nextProject
    ? caseStudyDetails.find((p) => p.slug === project.nextProject)
    : null;

  return (
    <div className="min-h-screen bg-sky-50 text-vanta-700 overflow-x-hidden">
      {/* ── Sticky Nav ─────────────────────────────────────── */}
      <nav className="fixed top-0 left-0 right-0 z-50 backdrop-blur-md bg-sky-50/80 border-b border-vanta-100">
        <div className="mx-auto max-w-7xl px-6 md:px-8 lg:px-12 flex items-center justify-between h-16">
          <Link
            href="/"
            className="text-lg font-[family-name:var(--font-sansita)] text-vanta-950 tracking-tight hover:text-vanta-700 transition-colors"
          >
            Vanta Studio
          </Link>
          <Link
            href="/#work"
            className="text-sm text-vanta-400 hover:text-vanta-700 transition-colors font-[family-name:var(--font-inter)] flex items-center gap-2"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M13 8H3m0 0l4-4m-4 4l4 4" />
            </svg>
            All Projects
          </Link>
        </div>
      </nav>

      {/* ── Full-viewport Bento Hero ─────────────────────── */}
      <section className="pt-20 pb-6 px-3 md:px-6 lg:px-10">
        {projectPhoneImages[project.slug] ? (
          /* ── Mobile app projects → bento grid ── */
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 auto-rows-auto gap-2.5 md:gap-3">

            {/* ── Info card (top-left, wide) ── */}
            <motion.div
              className="col-span-2 md:col-span-2 lg:col-span-3 rounded-2xl p-6 md:p-8 flex flex-col justify-center bg-white"
              style={{ border: `1px solid color-mix(in srgb, ${project.color} 40%, var(--vanta-100))` }}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.1, ease: EXPO_OUT }}
            >
              <span className="inline-block text-[10px] font-semibold uppercase tracking-[0.15em] text-vanta-400 mb-3 font-[family-name:var(--font-inter)]">
                {project.category}
              </span>
              <h1 className="text-3xl md:text-5xl lg:text-6xl font-[family-name:var(--font-sansita)] text-vanta-950 leading-[1.05] tracking-tight mb-3">
                {project.title}
              </h1>
              <p className="text-sm md:text-base text-vanta-500 leading-relaxed font-[family-name:var(--font-inter)] mb-5 max-w-lg">
                {project.subtitle}
              </p>
              <div className="flex flex-wrap gap-4 md:gap-6 text-xs font-[family-name:var(--font-inter)]">
                {[
                  { label: "Client", value: project.client },
                  { label: "Year", value: project.year },
                  { label: "Duration", value: project.duration },
                  { label: "Role", value: project.role },
                ].map((item) => (
                  <div key={item.label}>
                    <p className="text-vanta-300 text-[10px] uppercase tracking-wider mb-0.5">{item.label}</p>
                    <p className="text-vanta-700">{item.value}</p>
                  </div>
                ))}
              </div>
              {project.liveUrl && (
                <a
                  href={project.liveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-5 inline-flex items-center gap-1.5 w-fit px-5 py-2.5 rounded-full bg-vanta-950 text-white text-xs font-medium font-[family-name:var(--font-inter)] hover:bg-vanta-800 transition-colors"
                >
                  {project.liveLabel || "See it live"}
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                    <path d="M6 3h7v7M13 3L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </a>
              )}
            </motion.div>

            {/* ── Main phone card (top-right, tall — spans 2 rows) ── */}
            <motion.div
              className="col-span-2 md:col-span-2 lg:col-span-3 row-span-1 md:row-span-2 rounded-2xl flex items-center justify-center py-8 md:py-6 overflow-hidden"
              style={{ backgroundColor: `color-mix(in srgb, ${project.color} 25%, white)`, border: `1px solid color-mix(in srgb, ${project.color} 30%, var(--vanta-100))` }}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.2, ease: EXPO_OUT }}
            >
              <PhoneFrame
                src={projectPhoneImages[project.slug][0]}
                alt={`${project.title} main`}
                size="lg"
                delay={0.3}
                cycleImages={projectPhoneImages[project.slug]}
                cycleInterval={3500}
              />
            </motion.div>

            {/* ── Metrics row (below info card) ── */}
            {project.results.slice(0, 3).map((result, i) => (
              <motion.div
                key={i}
                className="col-span-1 rounded-2xl p-4 md:p-5 flex flex-col justify-center bg-white"
                style={{ border: `1px solid color-mix(in srgb, ${project.color} 30%, var(--vanta-100))` }}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.3 + i * 0.08, ease: EXPO_OUT }}
              >
                <p className="text-2xl md:text-3xl font-bold font-[family-name:var(--font-sansita)] text-vanta-950 mb-0.5">
                  {result.value}
                </p>
                <p className="text-[10px] md:text-xs text-vanta-400 font-[family-name:var(--font-inter)] leading-tight">
                  {result.label}
                </p>
              </motion.div>
            ))}

            {/* ── Tech stack card (full width) ── */}
            <motion.div
              className="col-span-2 md:col-span-4 lg:col-span-6 rounded-2xl p-5 md:p-6 bg-white"
              style={{ border: `1px solid color-mix(in srgb, ${project.color} 30%, var(--vanta-100))` }}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.5, ease: EXPO_OUT }}
            >
              <p className="text-vanta-300 text-[10px] uppercase tracking-wider mb-4 font-[family-name:var(--font-inter)]">
                Tech Stack
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
                {project.techStack.map((tech) => (
                  <div
                    key={tech}
                    className="flex flex-col items-center gap-2 p-3 md:p-4 rounded-xl"
                    style={{ backgroundColor: `color-mix(in srgb, ${project.color} 10%, var(--vanta-50))`, border: `1px solid color-mix(in srgb, ${project.color} 20%, var(--vanta-100))` }}
                  >
                    {techIcons[tech] ? (
                      <img src={techIcons[tech]} alt="" className="w-7 h-7 md:w-8 md:h-8" />
                    ) : (
                      <div className="w-7 h-7 md:w-8 md:h-8 rounded-lg flex items-center justify-center text-xs font-bold text-vanta-400" style={{ backgroundColor: `color-mix(in srgb, ${project.color} 20%, var(--vanta-100))` }}>
                        {tech.charAt(0)}
                      </div>
                    )}
                    <span className="text-[11px] text-vanta-600 font-medium font-[family-name:var(--font-inter)] text-center leading-tight">
                      {tech}
                    </span>
                  </div>
                ))}
              </div>
            </motion.div>

            {/* ── Phone 2 card ── */}
            {projectPhoneImages[project.slug][1] && (
              <motion.div
                className="col-span-1 rounded-2xl flex items-center justify-center py-6 overflow-hidden"
                style={{ backgroundColor: `color-mix(in srgb, ${project.color} 20%, white)`, border: `1px solid color-mix(in srgb, ${project.color} 30%, var(--vanta-100))` }}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.55, ease: EXPO_OUT }}
              >
                <PhoneFrame
                  src={projectPhoneImages[project.slug][1]}
                  alt={`${project.title} screen 2`}
                  size="sm"
                  delay={0.6}
                  alwaysShow
                />
              </motion.div>
            )}

            {/* ── Phone 3 card ── */}
            {projectPhoneImages[project.slug][2] && (
              <motion.div
                className="col-span-1 rounded-2xl flex items-center justify-center py-6 overflow-hidden"
                style={{ backgroundColor: `color-mix(in srgb, ${project.color} 20%, white)`, border: `1px solid color-mix(in srgb, ${project.color} 30%, var(--vanta-100))` }}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.6, ease: EXPO_OUT }}
              >
                <PhoneFrame
                  src={projectPhoneImages[project.slug][2]}
                  alt={`${project.title} screen 3`}
                  size="sm"
                  delay={0.65}
                  alwaysShow
                />
              </motion.div>
            )}

            {/* ── Challenge card (full width) ── */}
            <motion.div
              className="col-span-2 md:col-span-4 lg:col-span-6 rounded-2xl p-5 md:p-6 flex flex-col justify-center bg-white"
              style={{ border: `1px solid color-mix(in srgb, ${project.color} 30%, var(--vanta-100))` }}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.65, ease: EXPO_OUT }}
            >
              <p className="text-vanta-300 text-[10px] uppercase tracking-wider mb-2 font-[family-name:var(--font-inter)]">
                The Challenge
              </p>
              <p className="text-xs md:text-sm text-vanta-500 leading-relaxed font-[family-name:var(--font-inter)]">
                {project.challenge}
              </p>
            </motion.div>

          </div>
        ) : project.heroImage ? (
          /* ── Web projects → two-row layout ── */
          <div className="pt-8 space-y-6">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, ease: EXPO_OUT }}
              className="max-w-4xl"
            >
              <span className="inline-block text-[10px] font-semibold uppercase tracking-[0.15em] text-vanta-400 mb-3 font-[family-name:var(--font-inter)]">
                {project.category}
              </span>
              <h1 className="text-4xl md:text-6xl font-[family-name:var(--font-sansita)] text-vanta-950 leading-[1.05] tracking-tight mb-4">
                {project.title}
              </h1>
              <p className="text-base text-vanta-500 leading-relaxed font-[family-name:var(--font-inter)] mb-6 max-w-2xl">
                {project.subtitle}
              </p>
              <div className="flex flex-wrap gap-6 text-xs font-[family-name:var(--font-inter)]">
                {[
                  { label: "Client", value: project.client },
                  { label: "Year", value: project.year },
                  { label: "Duration", value: project.duration },
                  { label: "Role", value: project.role },
                ].map((item) => (
                  <div key={item.label}>
                    <p className="text-vanta-300 text-[10px] uppercase tracking-wider mb-0.5">{item.label}</p>
                    <p className="text-vanta-700">{item.value}</p>
                  </div>
                ))}
              </div>
              {project.liveUrl && (
                <a
                  href={project.liveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-6 inline-flex items-center gap-1.5 w-fit px-6 py-3 rounded-full bg-vanta-950 text-white text-sm font-medium font-[family-name:var(--font-inter)] hover:bg-vanta-800 transition-colors"
                >
                  {project.liveLabel || "See it live"}
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                    <path d="M6 3h7v7M13 3L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </a>
              )}
            </motion.div>
            <BrowserFrame
              src={project.heroImage}
              alt={project.title}
              color={project.color}
            />
          </div>
        ) : null}
      </section>

      {/* ── Approach ───────────────────────────────────────── */}
      <section className="py-12 md:py-16 border-t border-vanta-100">
        <Container>
          <motion.h2
            className="text-2xl md:text-3xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-12"
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6, ease: EXPO_OUT }}
          >
            My Approach
          </motion.h2>
          <div className="space-y-6">
            {project.approach.map((step, i) => (
              <motion.div
                key={i}
                className="flex gap-4 md:gap-6 items-start"
                initial={{ opacity: 0, x: -20 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5, delay: i * 0.08, ease: EXPO_OUT }}
              >
                <span className="flex-shrink-0 w-8 h-8 rounded-full bg-vanta-50 border border-vanta-100 flex items-center justify-center text-xs font-semibold text-vanta-400 font-[family-name:var(--font-inter)]">
                  {i + 1}
                </span>
                <p className="text-base text-vanta-500 leading-relaxed font-[family-name:var(--font-inter)] pt-1">
                  {step}
                </p>
              </motion.div>
            ))}
          </div>
        </Container>
      </section>

      {/* ── Key Features ───────────────────────────────────── */}
      <section className="py-12 md:py-16 border-t border-vanta-100">
        <Container>
          <motion.h2
            className="text-2xl md:text-3xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-12"
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6, ease: EXPO_OUT }}
          >
            Key Features
          </motion.h2>
          <div className="grid md:grid-cols-2 gap-6">
            {project.features.map((feature, i) => (
              <motion.div
                key={i}
                className="p-6 md:p-8 rounded-2xl bg-white border border-vanta-100 hover:border-vanta-200 hover:shadow-md transition-all duration-300"
                initial={{ opacity: 0, y: 20 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5, delay: i * 0.1, ease: EXPO_OUT }}
              >
                <div className="flex items-start gap-4">
                  <span className="flex-shrink-0 w-10 h-10 rounded-xl bg-vanta-50 border border-vanta-100 flex items-center justify-center text-sm font-bold text-vanta-300 font-[family-name:var(--font-sansita)]">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <div>
                    <h3 className="text-lg font-[family-name:var(--font-sansita)] text-vanta-950 mb-2">
                      {feature.title}
                    </h3>
                    <p className="text-sm text-vanta-500 leading-relaxed font-[family-name:var(--font-inter)]">
                      {feature.description}
                    </p>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </Container>
      </section>

      {/* ── Gallery ────────────────────────────────────────── */}
      {project.gallery.length > 0 && (
        <section className="py-12 md:py-16 border-t border-vanta-100">
          <div className="px-3 md:px-6 lg:px-10">
            <motion.h2
              className="text-xl md:text-2xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-6"
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.6, ease: EXPO_OUT }}
            >
              Gallery
            </motion.h2>
            <div className={`grid gap-2.5 md:gap-3 ${isMobileProject ? "grid-cols-3 md:grid-cols-4 lg:grid-cols-5" : "grid-cols-1 md:grid-cols-2 lg:grid-cols-3"}`}>
              {project.gallery.map((img, i) => (
                <motion.button
                  key={i}
                  onClick={() => setLightboxIndex(i)}
                  className={`relative rounded-xl overflow-hidden group cursor-pointer bg-white ${isMobileProject ? "aspect-[9/16]" : "aspect-[16/10]"}`}
                  style={{ border: `1px solid color-mix(in srgb, ${project.color} 30%, var(--vanta-100))` }}
                  initial={{ opacity: 0, y: 15 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.4, delay: i * 0.05, ease: EXPO_OUT }}
                  aria-label={`View ${project.title} screenshot ${i + 1} in fullscreen`}
                >
                  <Image
                    src={img}
                    alt={`${project.title} screenshot ${i + 1}`}
                    fill
                    className="object-cover object-top group-hover:scale-105 transition-transform duration-500"
                    sizes="(max-width: 768px) 33vw, 20vw"
                  />
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors duration-300 flex items-center justify-center">
                    <span className="opacity-0 group-hover:opacity-100 transition-opacity duration-300 w-8 h-8 rounded-full bg-white/60 backdrop-blur-sm flex items-center justify-center">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--vanta-700)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                      </svg>
                    </span>
                  </div>
                </motion.button>
              ))}
            </div>
          </div>

          {/* Lightbox */}
          <AnimatePresence>
            {lightboxIndex !== null && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
                onClick={() => setLightboxIndex(null)}
                role="dialog"
                aria-label="Image lightbox"
              >
                <motion.div
                  initial={{ scale: 0.9, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.9, opacity: 0 }}
                  transition={{ duration: 0.3, ease: EXPO_OUT }}
                  className="relative max-w-sm w-full aspect-[9/19.5] rounded-2xl overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Image
                    src={project.gallery[lightboxIndex]}
                    alt={`${project.title} screenshot ${lightboxIndex + 1}`}
                    fill
                    className="object-cover object-top"
                    sizes="400px"
                  />
                  {lightboxIndex > 0 && (
                    <button
                      onClick={() => setLightboxIndex(lightboxIndex - 1)}
                      className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center hover:bg-white/30 transition-colors"
                      aria-label="Previous image"
                    >
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M10 12L6 8l4-4" />
                      </svg>
                    </button>
                  )}
                  {lightboxIndex < project.gallery.length - 1 && (
                    <button
                      onClick={() => setLightboxIndex(lightboxIndex + 1)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center hover:bg-white/30 transition-colors"
                      aria-label="Next image"
                    >
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M6 4l4 4-4 4" />
                      </svg>
                    </button>
                  )}
                </motion.div>
                <button
                  onClick={() => setLightboxIndex(null)}
                  className="absolute top-6 right-6 w-10 h-10 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center hover:bg-white/30 transition-colors"
                  aria-label="Close lightbox"
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="white" strokeWidth="1.5" strokeLinecap="round">
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </section>
      )}

      {/* ── Results ────────────────────────────────────────── */}
      <section className="py-12 md:py-16 border-t border-vanta-100">
        <Container>
          <motion.h2
            className="text-2xl md:text-3xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-12"
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6, ease: EXPO_OUT }}
          >
            Results
          </motion.h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6 md:gap-8">
            {project.results.map((result, i) => (
              <motion.div
                key={i}
                className="text-center p-6 rounded-2xl bg-white border border-vanta-100"
                initial={{ opacity: 0, y: 20, scale: 0.95 }}
                whileInView={{ opacity: 1, y: 0, scale: 1 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5, delay: i * 0.1, ease: EXPO_OUT }}
              >
                <p className="text-3xl md:text-4xl font-bold font-[family-name:var(--font-sansita)] text-vanta-950 mb-2">
                  {result.value}
                </p>
                <p className="text-xs md:text-sm text-vanta-400 font-[family-name:var(--font-inter)]">
                  {result.label}
                </p>
              </motion.div>
            ))}
          </div>
        </Container>
      </section>

      {/* ── Testimonial ────────────────────────────────────── */}
      {project.testimonial && (
        <section className="py-12 md:py-16 border-t border-vanta-100">
          <Container>
            <motion.div
              className="max-w-3xl mx-auto text-center"
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.6, ease: EXPO_OUT }}
            >
              <div className="text-4xl text-vanta-200 font-[family-name:var(--font-sansita)] leading-none mb-4">
                &ldquo;
              </div>
              <blockquote className="text-xl md:text-2xl font-[family-name:var(--font-sansita)] text-vanta-800 leading-snug mb-8">
                {project.testimonial.quote}
              </blockquote>
              <div>
                <p className="text-sm font-semibold text-vanta-700 font-[family-name:var(--font-inter)]">
                  {project.testimonial.author}
                </p>
                <p className="text-xs text-vanta-400 font-[family-name:var(--font-inter)]">
                  {project.testimonial.role}
                </p>
              </div>
            </motion.div>
          </Container>
        </section>
      )}

      {/* ── Next Project / CTA ─────────────────────────────── */}
      <section className="py-12 md:py-16 border-t border-vanta-100">
        <Container>
          <div className="flex flex-col md:flex-row items-center justify-between gap-8">
            {/* CTA */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.6, ease: EXPO_OUT }}
            >
              <p className="text-sm text-vanta-300 uppercase tracking-wider font-[family-name:var(--font-inter)] mb-3">
                Like what you see?
              </p>
              <h3 className="text-2xl md:text-3xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-6">
                Let&apos;s build something together.
              </h3>
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="inline-flex items-center gap-2 px-8 py-4 rounded-full bg-vanta-950 text-white font-medium text-sm font-[family-name:var(--font-inter)] hover:bg-vanta-800 transition-colors shadow-lg shadow-vanta-950/10"
              >
                Start a conversation
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 8h10m0 0L9 4m4 4L9 12" />
                </svg>
              </a>
            </motion.div>

            {/* Next project */}
            {nextProject && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.6, delay: 0.1, ease: EXPO_OUT }}
                className="text-right"
              >
                <p className="text-sm text-vanta-300 uppercase tracking-wider font-[family-name:var(--font-inter)] mb-3">
                  Next Project
                </p>
                <Link
                  href={`/work/${nextProject.slug}`}
                  className="group inline-flex items-center gap-3"
                >
                  <span className="text-2xl md:text-3xl font-[family-name:var(--font-sansita)] text-vanta-950 group-hover:text-vanta-700 transition-colors">
                    {nextProject.title}
                  </span>
                  <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-vanta-300 group-hover:translate-x-1 transition-transform">
                    <path d="M3 8h10m0 0L9 4m4 4L9 12" />
                  </svg>
                </Link>
                <p className="text-sm text-vanta-400 font-[family-name:var(--font-inter)] mt-1">
                  {nextProject.category}
                </p>
              </motion.div>
            )}
          </div>
        </Container>
      </section>

      {/* ── Footer ─────────────────────────────────────────── */}
      <footer className="border-t border-vanta-100 py-8">
        <Container>
          <div className="flex flex-col md:flex-row items-center justify-between gap-4">
            <Link
              href="/"
              className="text-sm font-[family-name:var(--font-sansita)] text-vanta-400 hover:text-vanta-700 transition-colors"
            >
              Vanta Studio
            </Link>
            <p className="text-xs text-vanta-300 font-[family-name:var(--font-inter)]">
              &copy; 2026 Vanta Studio. All rights reserved.
            </p>
          </div>
        </Container>
      </footer>
    </div>
  );
}
