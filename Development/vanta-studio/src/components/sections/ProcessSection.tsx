"use client";

import { motion } from "motion/react";
import { Container } from "@/components/ui/Container";
import { TextReveal } from "@/components/animations/TextReveal";
import { useAnimationTrigger } from "@/hooks/useAnimationTrigger";
import { EXPO_OUT } from "@/lib/animations";
import { processSteps } from "@/lib/data";

/* ═══════════════════════════════════════════════════════════════
   CARD CONFIG — warm neutral palette
   ═══════════════════════════════════════════════════════════════ */
const cardStyles = [
  {
    bg: "bg-white",
    accent: "orange",
    pillBg: "bg-orange-500/8 border-orange-400/20 text-orange-600",
    labelColor: "text-vanta-400",
  },
  {
    bg: "bg-[#F7F3EE]",
    accent: "violet",
    pillBg: "bg-violet-500/8 border-violet-400/20 text-violet-600",
    labelColor: "text-vanta-400",
  },
  {
    bg: "bg-[#FFF7EF]",
    accent: "emerald",
    pillBg: "bg-emerald-500/8 border-emerald-400/20 text-emerald-600",
    labelColor: "text-vanta-400",
  },
  {
    bg: "bg-white",
    accent: "amber",
    pillBg: "bg-amber-500/8 border-amber-400/20 text-amber-600",
    labelColor: "text-vanta-400",
  },
];

/* ═══════════════════════════════════════════════════════════════
   RICH VISUAL MOCKUPS — full-width CSS-based motion illustrations
   ═══════════════════════════════════════════════════════════════ */

/** Card 01: Discovery — research dashboard with floating insight cards */
function DiscoveryVisual({ anim }: { anim: string }) {
  return (
    <motion.div
      variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0, transition: { duration: 0.8, delay: 0.2, ease: EXPO_OUT } } }}
      initial="hidden" animate={anim}
      className="relative w-full h-[180px] md:h-[220px] overflow-hidden px-4 md:px-6 pt-4 md:pt-6"
    >
      {/* Accent glow */}
      <div className="absolute top-4 right-8 w-32 h-32 bg-orange-400/15 rounded-full blur-[40px]" />

      {/* Main card stack — stacked research cards */}
      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={anim === "visible" ? { y: 0, opacity: 1 } : {}}
        transition={{ duration: 0.7, delay: 0.3, ease: EXPO_OUT }}
        className="relative mx-auto max-w-[280px]"
      >
        {/* Back card */}
        <div className="absolute top-2 left-3 right-3 h-[160px] rounded-xl bg-orange-100/60 border border-orange-200/40" />

        {/* Front card — interview dashboard */}
        <div className="relative rounded-xl bg-white border border-stone-200/80 shadow-lg shadow-black/5 p-4">
          {/* Header row */}
          <div className="flex items-center gap-2 mb-4">
            <div className="w-7 h-7 rounded-lg bg-orange-500/10 flex items-center justify-center">
              <div className="w-3.5 h-3.5 rounded-full border-2 border-orange-500" />
            </div>
            <div>
              <div className="h-2 w-20 rounded-full bg-stone-800/70" />
              <div className="h-1.5 w-14 rounded-full bg-stone-300 mt-1" />
            </div>
            <motion.div
              className="ml-auto px-2 py-0.5 rounded-full bg-green-500/10 border border-green-400/30"
              animate={anim === "visible" ? { opacity: [0.5, 1, 0.5] } : {}}
              transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
            >
              <div className="h-1.5 w-8 rounded-full bg-green-500/60" />
            </motion.div>
          </div>

          {/* Insight rows */}
          {[
            { w: "85%", accent: true },
            { w: "70%", accent: false },
            { w: "92%", accent: false },
            { w: "60%", accent: true },
          ].map((row, i) => (
            <motion.div
              key={i}
              className="flex items-center gap-2.5 mb-2.5"
              initial={{ x: -20, opacity: 0 }}
              animate={anim === "visible" ? { x: 0, opacity: 1 } : {}}
              transition={{ duration: 0.5, delay: 0.5 + i * 0.1, ease: EXPO_OUT }}
            >
              <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${row.accent ? "bg-orange-400" : "bg-stone-300"}`} />
              <div className="h-2 rounded-full bg-stone-200/80" style={{ width: row.w }} />
            </motion.div>
          ))}

          {/* Mini bar chart at bottom */}
          <div className="flex items-end gap-1.5 mt-4 h-8">
            {[60, 85, 45, 100, 70, 55, 90].map((h, i) => (
              <motion.div
                key={i}
                className="flex-1 rounded-t bg-orange-400/20"
                initial={{ scaleY: 0 }}
                animate={anim === "visible" ? { scaleY: 1 } : {}}
                transition={{ duration: 0.5, delay: 0.8 + i * 0.05, ease: EXPO_OUT }}
                style={{ height: `${h}%`, transformOrigin: "bottom" }}
              />
            ))}
          </div>
        </div>
      </motion.div>

      {/* Floating badge */}
      <motion.div
        className="absolute top-6 right-4 px-2.5 py-1.5 rounded-lg bg-white shadow-lg shadow-black/8 border border-stone-100"
        initial={{ opacity: 0, scale: 0.8, y: 10 }}
        animate={anim === "visible" ? { opacity: 1, scale: 1, y: 0 } : {}}
        transition={{ duration: 0.5, delay: 1, ease: EXPO_OUT }}
      >
        <div className="flex items-center gap-1.5">
          <div className="w-4 h-4 rounded-full bg-orange-500/15 flex items-center justify-center text-[8px] text-orange-600 font-bold">!</div>
          <div className="h-1.5 w-12 rounded-full bg-stone-300" />
        </div>
      </motion.div>
    </motion.div>
  );
}

/** Card 02: Design — Figma-like design tool with layers, color swatches, artboard */
function DesignVisual({ anim }: { anim: string }) {
  return (
    <motion.div
      variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0, transition: { duration: 0.8, delay: 0.3, ease: EXPO_OUT } } }}
      initial="hidden" animate={anim}
      className="relative w-full h-[180px] md:h-[220px] overflow-hidden px-4 md:px-6 pt-4 md:pt-6"
    >
      {/* Accent glow */}
      <div className="absolute top-8 left-8 w-32 h-32 bg-violet-400/15 rounded-full blur-[40px]" />

      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={anim === "visible" ? { y: 0, opacity: 1 } : {}}
        transition={{ duration: 0.7, delay: 0.3, ease: EXPO_OUT }}
        className="relative mx-auto max-w-[300px]"
      >
        {/* Design tool window */}
        <div className="rounded-xl bg-[#1C1C28] border border-white/10 shadow-xl shadow-black/20 overflow-hidden">
          {/* Title bar */}
          <div className="flex items-center gap-1.5 px-3 py-2 border-b border-white/5">
            <div className="w-2 h-2 rounded-full bg-red-400/70" />
            <div className="w-2 h-2 rounded-full bg-yellow-400/70" />
            <div className="w-2 h-2 rounded-full bg-green-400/70" />
            <div className="h-1.5 w-16 rounded bg-white/10 ml-3" />
          </div>

          {/* Content area */}
          <div className="flex h-[155px]">
            {/* Left sidebar — layers */}
            <div className="w-16 border-r border-white/5 p-2 space-y-1.5">
              {[1, 2, 3, 4, 5].map((_, i) => (
                <motion.div
                  key={i}
                  className={`h-2 rounded-sm ${i === 1 ? "bg-violet-400/40" : "bg-white/8"}`}
                  style={{ width: `${60 + (i * 7) % 30}%` }}
                  initial={{ opacity: 0, x: -8 }}
                  animate={anim === "visible" ? { opacity: 1, x: 0 } : {}}
                  transition={{ duration: 0.4, delay: 0.6 + i * 0.06, ease: EXPO_OUT }}
                />
              ))}
            </div>

            {/* Canvas */}
            <div className="flex-1 p-3 relative bg-[#2A2A3A]">
              {/* Artboard */}
              <motion.div
                className="w-full h-full rounded-lg bg-white/95 p-2.5 relative"
                initial={{ scale: 0.85, opacity: 0 }}
                animate={anim === "visible" ? { scale: 1, opacity: 1 } : {}}
                transition={{ duration: 0.6, delay: 0.5, ease: EXPO_OUT }}
              >
                {/* Nav bar mockup */}
                <div className="flex items-center justify-between mb-2">
                  <div className="h-1.5 w-10 rounded-full bg-violet-500/30" />
                  <div className="flex gap-1">
                    <div className="h-1 w-5 rounded-full bg-stone-300" />
                    <div className="h-1 w-5 rounded-full bg-stone-300" />
                    <div className="h-1 w-5 rounded-full bg-stone-300" />
                  </div>
                </div>
                {/* Hero mockup */}
                <motion.div
                  className="h-10 rounded bg-gradient-to-r from-violet-500/15 to-purple-500/10 mb-2 flex items-center justify-center"
                  initial={{ scaleX: 0 }}
                  animate={anim === "visible" ? { scaleX: 1 } : {}}
                  transition={{ duration: 0.6, delay: 0.7, ease: EXPO_OUT }}
                  style={{ transformOrigin: "left" }}
                >
                  <div className="h-1.5 w-16 rounded-full bg-violet-500/25" />
                </motion.div>
                {/* Card row */}
                <div className="flex gap-1.5">
                  {[0, 1, 2].map((i) => (
                    <motion.div
                      key={i}
                      className="flex-1 h-9 rounded bg-stone-100 border border-stone-200/60"
                      initial={{ y: 12, opacity: 0 }}
                      animate={anim === "visible" ? { y: 0, opacity: 1 } : {}}
                      transition={{ duration: 0.4, delay: 0.9 + i * 0.08, ease: EXPO_OUT }}
                    >
                      <div className="h-4 rounded-t bg-violet-500/8" />
                      <div className="p-1">
                        <div className="h-1 w-8 rounded-full bg-stone-300" />
                      </div>
                    </motion.div>
                  ))}
                </div>

                {/* Selection outline with handles */}
                <motion.div
                  className="absolute inset-x-2 top-8 h-12 border-2 border-violet-500 rounded pointer-events-none"
                  initial={{ opacity: 0 }}
                  animate={anim === "visible" ? { opacity: [0, 1, 1, 0.7, 1] } : {}}
                  transition={{ duration: 3, delay: 1.2, repeat: Infinity }}
                >
                  <div className="absolute -top-1 -left-1 w-2 h-2 rounded-full bg-violet-500 border border-white" />
                  <div className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-violet-500 border border-white" />
                  <div className="absolute -bottom-1 -left-1 w-2 h-2 rounded-full bg-violet-500 border border-white" />
                  <div className="absolute -bottom-1 -right-1 w-2 h-2 rounded-full bg-violet-500 border border-white" />
                </motion.div>
              </motion.div>
            </div>

            {/* Right panel — properties */}
            <div className="w-16 border-l border-white/5 p-2 space-y-2">
              {/* Color swatches */}
              <div className="flex gap-1 flex-wrap">
                {["bg-violet-400", "bg-purple-300", "bg-indigo-400", "bg-white"].map((c, i) => (
                  <motion.div
                    key={i}
                    className={`w-3 h-3 rounded-sm ${c} ${c === "bg-white" ? "border border-white/20" : ""}`}
                    initial={{ scale: 0 }}
                    animate={anim === "visible" ? { scale: 1 } : {}}
                    transition={{ duration: 0.3, delay: 1 + i * 0.05 }}
                  />
                ))}
              </div>
              {/* Property fields */}
              <div className="space-y-1.5">
                <div className="h-1.5 w-full rounded-sm bg-white/8" />
                <div className="h-1.5 w-3/4 rounded-sm bg-white/8" />
                <div className="h-1.5 w-full rounded-sm bg-white/8" />
              </div>
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

/** Card 03: Development — VS Code-like editor with file tree, code, terminal */
function DevelopmentVisual({ anim }: { anim: string }) {
  const codeLines = [
    { indent: 0, segments: [{ w: 14, c: "bg-purple-400/70" }, { w: 22, c: "bg-cyan-400/60" }, { w: 8, c: "bg-white/30" }] },
    { indent: 1, segments: [{ w: 18, c: "bg-emerald-400/70" }, { w: 30, c: "bg-amber-300/50" }] },
    { indent: 2, segments: [{ w: 12, c: "bg-cyan-400/60" }, { w: 20, c: "bg-white/25" }, { w: 14, c: "bg-emerald-400/60" }] },
    { indent: 2, segments: [{ w: 26, c: "bg-amber-300/50" }, { w: 10, c: "bg-purple-400/60" }] },
    { indent: 2, segments: [{ w: 14, c: "bg-rose-400/60" }, { w: 18, c: "bg-white/25" }] },
    { indent: 1, segments: [{ w: 8, c: "bg-purple-400/70" }] },
    { indent: 0, segments: [{ w: 10, c: "bg-purple-400/70" }] },
    { indent: 0, segments: [] },
    { indent: 0, segments: [{ w: 20, c: "bg-emerald-400/70" }, { w: 16, c: "bg-cyan-400/60" }] },
    { indent: 1, segments: [{ w: 14, c: "bg-amber-300/50" }, { w: 28, c: "bg-white/25" }] },
  ];

  return (
    <motion.div
      variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0, transition: { duration: 0.8, delay: 0.4, ease: EXPO_OUT } } }}
      initial="hidden" animate={anim}
      className="relative w-full h-[180px] md:h-[220px] overflow-hidden px-4 md:px-6 pt-4 md:pt-6"
    >
      {/* Accent glow */}
      <div className="absolute bottom-4 right-8 w-32 h-32 bg-emerald-400/10 rounded-full blur-[40px]" />

      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={anim === "visible" ? { y: 0, opacity: 1 } : {}}
        transition={{ duration: 0.7, delay: 0.4, ease: EXPO_OUT }}
        className="relative mx-auto max-w-[300px]"
      >
        {/* Editor window */}
        <div className="rounded-xl bg-[#0D1117] border border-white/8 shadow-xl shadow-black/30 overflow-hidden">
          {/* Title bar */}
          <div className="flex items-center gap-1.5 px-3 py-2 bg-[#161B22] border-b border-white/5">
            <div className="w-2 h-2 rounded-full bg-red-400/70" />
            <div className="w-2 h-2 rounded-full bg-yellow-400/70" />
            <div className="w-2 h-2 rounded-full bg-green-400/70" />
            {/* Tabs */}
            <div className="ml-3 flex gap-0.5">
              <div className="px-2 py-0.5 rounded-t bg-[#0D1117] border-t border-x border-white/8">
                <div className="h-1 w-10 rounded bg-white/30" />
              </div>
              <div className="px-2 py-0.5">
                <div className="h-1 w-8 rounded bg-white/10" />
              </div>
            </div>
          </div>

          <div className="flex h-[148px]">
            {/* File tree */}
            <div className="w-14 border-r border-white/5 p-1.5 space-y-1">
              {["bg-emerald-400/40", "bg-white/12", "bg-white/12", "bg-white/8", "bg-white/8", "bg-white/12", "bg-white/8"].map((c, i) => (
                <motion.div
                  key={i}
                  className={`h-1.5 rounded-sm ${c}`}
                  style={{ width: `${50 + (i * 11) % 40}%`, marginLeft: i > 0 && i < 5 ? "6px" : "0" }}
                  initial={{ opacity: 0 }}
                  animate={anim === "visible" ? { opacity: 1 } : {}}
                  transition={{ duration: 0.3, delay: 0.6 + i * 0.04 }}
                />
              ))}
            </div>

            {/* Code area */}
            <div className="flex-1 flex flex-col">
              <div className="flex-1 p-2 font-mono relative">
                {codeLines.map((line, i) => (
                  <motion.div
                    key={i}
                    className="flex items-center gap-0.5 mb-[3px]"
                    initial={{ opacity: 0, x: -10 }}
                    animate={anim === "visible" ? { opacity: 1, x: 0 } : {}}
                    transition={{ duration: 0.35, delay: 0.7 + i * 0.06, ease: EXPO_OUT }}
                  >
                    {/* Line number */}
                    <span className="w-4 text-right text-[6px] text-white/15 font-mono mr-1.5 flex-shrink-0">{i + 1}</span>
                    {/* Indent */}
                    {line.indent > 0 && <div style={{ width: line.indent * 8 }} className="flex-shrink-0" />}
                    {/* Code tokens */}
                    {line.segments.map((seg, j) => (
                      <div key={j} className={`h-1.5 rounded-sm mr-1 ${seg.c}`} style={{ width: seg.w }} />
                    ))}
                  </motion.div>
                ))}

                {/* Blinking cursor */}
                <motion.div
                  className="absolute w-[1.5px] h-2.5 bg-emerald-400 rounded-full"
                  style={{ left: 64, top: 94 }}
                  animate={anim === "visible" ? { opacity: [1, 1, 0, 0] } : { opacity: 0 }}
                  transition={{ duration: 1, repeat: Infinity, times: [0, 0.5, 0.5, 1] }}
                />
              </div>

              {/* Terminal */}
              <div className="h-8 border-t border-white/5 bg-[#0D1117] px-2 py-1">
                <motion.div
                  className="flex items-center gap-1"
                  initial={{ opacity: 0 }}
                  animate={anim === "visible" ? { opacity: 1 } : {}}
                  transition={{ delay: 1.4 }}
                >
                  <div className="h-1 w-2 rounded-sm bg-emerald-400/50" />
                  <div className="h-1 w-20 rounded-sm bg-white/15" />
                  <motion.div
                    className="h-1.5 w-[1px] bg-emerald-400/70"
                    animate={anim === "visible" ? { opacity: [1, 1, 0, 0] } : { opacity: 0 }}
                    transition={{ duration: 1, repeat: Infinity, times: [0, 0.5, 0.5, 1] }}
                  />
                </motion.div>
              </div>
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

/** Card 04: Launch — analytics dashboard with live metrics */
function LaunchVisual({ anim }: { anim: string }) {
  return (
    <motion.div
      variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0, transition: { duration: 0.8, delay: 0.4, ease: EXPO_OUT } } }}
      initial="hidden" animate={anim}
      className="relative w-full h-[180px] md:h-[220px] overflow-hidden px-4 md:px-6 pt-4 md:pt-6"
    >
      {/* Accent glow */}
      <div className="absolute top-4 left-8 w-32 h-32 bg-amber-400/15 rounded-full blur-[40px]" />

      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={anim === "visible" ? { y: 0, opacity: 1 } : {}}
        transition={{ duration: 0.7, delay: 0.4, ease: EXPO_OUT }}
        className="relative mx-auto max-w-[300px]"
      >
        {/* Dashboard card */}
        <div className="rounded-xl bg-white border border-stone-200/80 shadow-lg shadow-black/5 p-4">
          {/* Header */}
          <div className="flex items-center justify-between mb-4">
            <div>
              <div className="h-2 w-16 rounded-full bg-stone-800/70" />
              <div className="h-1.5 w-10 rounded-full bg-stone-300 mt-1" />
            </div>
            <motion.div
              className="flex items-center gap-1 px-2 py-1 rounded-full bg-emerald-50 border border-emerald-200/50"
              animate={anim === "visible" ? { scale: [1, 1.05, 1] } : {}}
              transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
            >
              <div className="w-1 h-1 rounded-full bg-emerald-500" />
              <div className="h-1.5 w-6 rounded-full bg-emerald-500/50" />
            </motion.div>
          </div>

          {/* KPI row */}
          <div className="flex gap-2 mb-4">
            {[
              { label: 12, color: "bg-amber-500/15 border-amber-200/40", text: "text-amber-600" },
              { label: 8, color: "bg-emerald-500/10 border-emerald-200/40", text: "text-emerald-600" },
              { label: 24, color: "bg-violet-500/10 border-violet-200/40", text: "text-violet-600" },
            ].map((kpi, i) => (
              <motion.div
                key={i}
                className={`flex-1 rounded-lg border p-2 ${kpi.color}`}
                initial={{ scale: 0.8, opacity: 0 }}
                animate={anim === "visible" ? { scale: 1, opacity: 1 } : {}}
                transition={{ duration: 0.4, delay: 0.7 + i * 0.1, ease: EXPO_OUT }}
              >
                <div className={`text-[11px] font-bold ${kpi.text} font-[family-name:var(--font-sansita)]`}>{kpi.label}k</div>
                <div className="h-1 w-8 rounded-full bg-stone-300 mt-0.5" />
              </motion.div>
            ))}
          </div>

          {/* Chart area */}
          <div className="relative h-16 mb-2">
            {/* Grid lines */}
            <div className="absolute inset-0 flex flex-col justify-between">
              {[0, 1, 2].map((i) => (
                <div key={i} className="w-full h-px bg-stone-100" />
              ))}
            </div>

            {/* Chart line via SVG */}
            <svg viewBox="0 0 260 60" fill="none" className="absolute inset-0 w-full h-full" preserveAspectRatio="none">
              <motion.path
                d="M0 50 C20 48 40 35 65 30 C90 25 110 40 130 28 C150 16 170 20 195 10 C210 5 240 8 260 3"
                stroke="#D97706" strokeWidth="2" fill="none" strokeLinecap="round"
                initial={{ pathLength: 0 }}
                animate={anim === "visible" ? { pathLength: 1 } : {}}
                transition={{ duration: 1.5, delay: 0.9, ease: EXPO_OUT }}
              />
              <motion.path
                d="M0 50 C20 48 40 35 65 30 C90 25 110 40 130 28 C150 16 170 20 195 10 C210 5 240 8 260 3 L260 60 L0 60 Z"
                fill="#D97706" fillOpacity="0.06"
                initial={{ opacity: 0 }}
                animate={anim === "visible" ? { opacity: 1 } : {}}
                transition={{ duration: 0.8, delay: 2 }}
              />
            </svg>

            {/* Animated pulse dot at line tip */}
            <motion.div
              className="absolute w-2.5 h-2.5 rounded-full bg-amber-500 border-2 border-white shadow-sm"
              style={{ right: 0, top: 2 }}
              initial={{ scale: 0 }}
              animate={anim === "visible" ? { scale: [0, 1.2, 1] } : {}}
              transition={{ duration: 0.5, delay: 2.2, ease: EXPO_OUT }}
            >
              <motion.div
                className="absolute inset-0 rounded-full bg-amber-400"
                animate={anim === "visible" ? { scale: [1, 2.5], opacity: [0.4, 0] } : {}}
                transition={{ duration: 1.5, repeat: Infinity, delay: 2.5 }}
              />
            </motion.div>
          </div>

          {/* Bottom row — mini stats */}
          <div className="flex items-center gap-3 pt-2 border-t border-stone-100">
            {[1, 2, 3].map((_, i) => (
              <motion.div
                key={i}
                className="flex items-center gap-1.5"
                initial={{ opacity: 0 }}
                animate={anim === "visible" ? { opacity: 1 } : {}}
                transition={{ delay: 1.5 + i * 0.1 }}
              >
                <div className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                <div className="h-1.5 w-8 rounded-full bg-stone-200" />
              </motion.div>
            ))}
          </div>
        </div>
      </motion.div>

      {/* Floating success badge */}
      <motion.div
        className="absolute bottom-6 right-3 px-2.5 py-1.5 rounded-lg bg-white shadow-lg shadow-black/8 border border-stone-100"
        initial={{ opacity: 0, scale: 0.8, x: 10 }}
        animate={anim === "visible" ? { opacity: 1, scale: 1, x: 0 } : {}}
        transition={{ duration: 0.5, delay: 2, ease: EXPO_OUT }}
      >
        <div className="flex items-center gap-1.5">
          <div className="w-3.5 h-3.5 rounded-full bg-emerald-500/15 flex items-center justify-center text-[7px] text-emerald-600">&#10003;</div>
          <div className="h-1.5 w-10 rounded-full bg-stone-300" />
        </div>
      </motion.div>
    </motion.div>
  );
}

const cardVisuals = [DiscoveryVisual, DesignVisual, DevelopmentVisual, LaunchVisual];

/* ═══════════════════════════════════════════════════════════════
   BENTO CARD — unified layout, warm neutral palette
   ═══════════════════════════════════════════════════════════════ */
function BentoCard({ index, animateState }: { index: number; animateState: string }) {
  const step = processSteps[index];
  const style = cardStyles[index];
  const Visual = cardVisuals[index];

  return (
    <motion.div
      variants={{
        hidden: { opacity: 0, y: 40 },
        visible: {
          opacity: 1, y: 0,
          transition: { duration: 0.6, ease: EXPO_OUT, delay: index * 0.15 },
        },
      }}
      initial="hidden"
      animate={animateState}
      whileHover={{ y: -6, scale: 1.02, transition: { duration: 0.3, ease: EXPO_OUT } }}
      className={`relative overflow-hidden rounded-[1.75rem] group cursor-default border border-vanta-200/60 shadow-sm hover:shadow-xl transition-shadow duration-300 ${style.bg}`}
    >
      {/* Background number — top-right, subtle */}
      <motion.span
        variants={{
          hidden: { opacity: 0, scale: 0.7 },
          visible: { opacity: 1, scale: 1, transition: { duration: 0.8, ease: EXPO_OUT, delay: index * 0.12 + 0.2 } },
        }}
        initial="hidden"
        animate={animateState}
        className="absolute top-2 right-4 text-[80px] md:text-[120px] font-bold leading-none select-none pointer-events-none font-[family-name:var(--font-sansita)] text-vanta-950/[0.06]"
      >
        {step.number}
      </motion.span>

      {/* Card content */}
      <div className="relative z-10 flex flex-col h-full">
        {/* Visual */}
        <div className="relative overflow-hidden">
          <Visual anim={animateState} />
        </div>

        {/* Text content */}
        <div className="p-5 md:p-8 flex flex-col flex-1">
          <motion.h3
            variants={{ hidden: { opacity: 0, y: 12 }, visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: EXPO_OUT, delay: index * 0.15 + 0.15 } } }}
            initial="hidden" animate={animateState}
            className="font-[family-name:var(--font-sansita)] leading-[1.1] mb-3 text-[26px] md:text-[32px] text-vanta-950"
          >
            {step.title}
          </motion.h3>
          <motion.p
            variants={{ hidden: { opacity: 0, y: 8 }, visible: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EXPO_OUT, delay: index * 0.15 + 0.25 } } }}
            initial="hidden" animate={animateState}
            className="text-[14px] leading-relaxed mb-6 font-[family-name:var(--font-inter)] text-vanta-500"
          >
            {step.description}
          </motion.p>
          <motion.div
            variants={{ hidden: { opacity: 0 }, visible: { opacity: 1, transition: { duration: 0.4, delay: index * 0.15 + 0.35 } } }}
            initial="hidden" animate={animateState}
            className="mt-auto"
          >
            <p className={`text-[10px] font-semibold uppercase tracking-[0.15em] mb-2 font-[family-name:var(--font-inter)] ${style.labelColor}`}>
              {step.itemsLabel}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {step.items.map((item) => (
                <span key={item} className={`text-[12px] font-medium px-3 py-1 rounded-full border font-[family-name:var(--font-inter)] ${style.pillBg}`}>
                  {item}
                </span>
              ))}
            </div>
          </motion.div>
        </div>
      </div>

      {/* Hover glow overlay */}
      <div className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500 bg-gradient-to-t from-black/[0.01] to-black/[0.02] pointer-events-none rounded-[1.75rem]" />
    </motion.div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   MAIN SECTION
   ═══════════════════════════════════════════════════════════════ */
export function ProcessSection() {
  const animateState = useAnimationTrigger();

  return (
    <section id="process" className="relative min-h-screen py-20 md:py-[120px]">
      <Container className="relative z-10">
        {/* ── Heading ──────────────────────────────── */}
        <div className="text-center mb-16 md:mb-20 max-w-2xl mx-auto">
          <motion.div
            variants={{ hidden: { scaleX: 0, opacity: 0 }, visible: { scaleX: 1, opacity: 1, transition: { duration: 0.8, ease: EXPO_OUT } } }}
            initial="hidden" animate={animateState}
            className="w-16 h-px bg-white/40 mx-auto mb-6 origin-center"
          />
          <motion.div
            variants={{ hidden: { opacity: 0, y: 10 }, visible: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EXPO_OUT, delay: 0.15 } } }}
            initial="hidden" animate={animateState}
          >
            <span className="inline-block text-[11px] font-semibold uppercase tracking-[0.2em] bg-white/80 backdrop-blur-sm rounded-full px-4 py-1.5 border border-white/40 text-amber-600 mb-5 font-[family-name:var(--font-inter)] shadow-sm">
              Our Process
            </span>
          </motion.div>
          <TextReveal
            text="How we turn ideas into products people love"
            as="h2"
            className="text-3xl md:text-4xl lg:text-5xl text-white leading-[1.08] tracking-tight drop-shadow-[0_2px_8px_rgba(0,0,0,0.3)]"
          />
          <motion.div
            variants={{ hidden: { opacity: 0, y: 10 }, visible: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EXPO_OUT, delay: 0.3 } } }}
            initial="hidden" animate={animateState}
          >
            <p className="mt-5 text-base md:text-lg text-white/70 leading-relaxed font-[family-name:var(--font-inter)]">
              A proven process refined across 120+ projects.
            </p>
          </motion.div>
        </div>

        {/* ── Bento Grid ─────────────────────────────────── */}
        <div className="relative max-w-5xl mx-auto">
          {/* Background blurs for depth */}
          <div className="absolute top-20 -left-20 w-72 h-72 bg-orange-300/10 rounded-full blur-[100px] pointer-events-none" />
          <div className="absolute bottom-20 -right-20 w-64 h-64 bg-violet-300/10 rounded-full blur-[100px] pointer-events-none" />

          {/* Timeline connector — desktop only */}
          <div className="hidden md:block absolute left-1/2 top-8 bottom-8 w-0.5 -translate-x-1/2 z-0">
            <motion.div
              className="h-full rounded-full origin-top"
              style={{ background: "linear-gradient(to bottom, rgba(249,115,22,0.35), rgba(249,115,22,0.15), rgba(139,92,246,0.1), transparent)" }}
              variants={{ hidden: { scaleY: 0, opacity: 0 }, visible: { scaleY: 1, opacity: 1, transition: { duration: 1.2, ease: EXPO_OUT, delay: 0.5 } } }}
              initial="hidden"
              animate={animateState}
            />
          </div>

          <div className="grid md:grid-cols-2 gap-4 md:gap-6 relative z-10">
            <BentoCard index={0} animateState={animateState} />
            <BentoCard index={1} animateState={animateState} />
            <BentoCard index={2} animateState={animateState} />
            <BentoCard index={3} animateState={animateState} />
          </div>
        </div>

        {/* ── Trust Metrics ─────────────────────────────── */}
        <motion.div
          variants={{ hidden: { opacity: 0, y: 30 }, visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: EXPO_OUT, delay: 1.2 } } }}
          initial="hidden" animate={animateState}
          className="mt-24 md:mt-32"
        >
          <h3 className="text-center text-2xl md:text-3xl font-[family-name:var(--font-sansita)] text-white mb-10 drop-shadow-[0_2px_4px_rgba(0,0,0,0.2)]">
            Why teams trust our process
          </h3>
          <div className="flex flex-col sm:flex-row items-center justify-center bg-white/80 backdrop-blur-md rounded-2xl border border-white/30 shadow-xl shadow-black/8 max-w-3xl mx-auto py-8 px-4">
            {[
              { value: "120+", label: "projects shipped" },
              { value: "15+", label: "startups launched" },
              { value: "40%", label: "avg UX improvement" },
            ].map((m, i) => (
              <div key={m.label} className="flex items-center">
                <div className="text-center px-8 md:px-12 py-2">
                  <p className="text-4xl md:text-5xl font-bold text-vanta-950 font-[family-name:var(--font-sansita)] leading-none">{m.value}</p>
                  <p className="text-sm text-vanta-500 mt-2 font-[family-name:var(--font-inter)]">{m.label}</p>
                </div>
                {i < 2 && <div className="hidden sm:block w-px h-12 bg-vanta-200/50" />}
              </div>
            ))}
          </div>
        </motion.div>

        {/* ── Final CTA ────────────────────────────────── */}
        <motion.div
          variants={{ hidden: { opacity: 0, y: 30 }, visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: EXPO_OUT, delay: 1.6 } } }}
          initial="hidden" animate={animateState}
          className="mt-20 md:mt-28 flex justify-center"
        >
          <div className="relative bg-white/80 backdrop-blur-md rounded-[2rem] border border-white/30 px-10 py-10 md:px-16 md:py-14 text-center shadow-xl shadow-black/8">
            <h3 className="text-2xl md:text-3xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-3">
              Ready to build your product?
            </h3>
            <p className="text-sm md:text-base text-vanta-500 mb-7 font-[family-name:var(--font-inter)] max-w-md mx-auto">
              Let&apos;s turn your idea into something people love.
            </p>
            <motion.button
              whileHover={{ scale: 1.04, y: -1 }}
              whileTap={{ scale: 0.97 }}
              transition={{ duration: 0.2, ease: EXPO_OUT }}
              className="inline-flex items-center gap-2.5 bg-gradient-to-r from-orange-500 to-amber-500 text-white font-semibold text-sm px-8 py-4 rounded-full shadow-lg shadow-orange-500/25 hover:shadow-xl hover:shadow-orange-500/30 transition-shadow font-[family-name:var(--font-inter)]"
            >
              Start your project
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12h14" /><path d="m12 5 7 7-7 7" />
              </svg>
            </motion.button>
          </div>
        </motion.div>
      </Container>
    </section>
  );
}
