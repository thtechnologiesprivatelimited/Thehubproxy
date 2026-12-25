"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion, useInView, useMotionValue, useSpring, AnimatePresence } from "motion/react";
import { Container } from "@/components/ui/Container";
import { FadeIn } from "@/components/animations/FadeIn";
import { TextReveal } from "@/components/animations/TextReveal";
import { caseStudies } from "@/lib/data";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { EXPO_OUT } from "@/lib/animations";
import { useAnimationTrigger } from "@/hooks/useAnimationTrigger";
import type { CaseStudy } from "@/types";

/* ═══════════════════════════════════════════════════════════════
   CONSTANTS
   ═══════════════════════════════════════════════════════════════ */

const EASE_PRIMARY = EXPO_OUT;

const FILTER_CATEGORIES = [
  { label: "All", value: "all" },
  { label: "Web", value: "web" },
  { label: "Mobile", value: "mobile" },
  { label: "SaaS", value: "saas" },
  { label: "Product", value: "product" },
];

/* Keep these honest and checkable. A client can verify every number here from
 * the case studies below, which is exactly why they build trust. Adjust to your
 * real totals before launch. */
const TRUST_METRICS = [
  { value: 7, suffix: "", label: "products shipped" },
  { value: 4, suffix: "+", label: "live in production" },
  { value: 50, suffix: "K+", label: "users reached" },
];

/* Compound entrance animation variant */
const compoundFadeIn = {
  hidden: { opacity: 0, y: 40, scale: 0.96 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.6, ease: EASE_PRIMARY },
  },
};

/* ═══════════════════════════════════════════════════════════════
   COUNTER ANIMATION HOOK
   ═══════════════════════════════════════════════════════════════ */

function useCounter(target: number, isInView: boolean) {
  const [count, setCount] = useState(0);
  const hasAnimated = useRef(false);

  useEffect(() => {
    if (!isInView || hasAnimated.current) return;
    hasAnimated.current = true;

    const duration = 1500;
    const start = performance.now();
    let rafId: number;

    function tick(now: number) {
      const elapsed = now - start;
      const progress = Math.min(elapsed / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      setCount(Math.round(eased * target));
      if (progress < 1) rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(rafId);
  }, [isInView, target]);

  return count;
}

/* ═══════════════════════════════════════════════════════════════
   TRUST METRIC CARD
   ═══════════════════════════════════════════════════════════════ */

function TrustMetricCard({ metric, delay }: { metric: typeof TRUST_METRICS[number]; delay: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const isInView = useInView(ref, { once: true, amount: 0.5 });
  const count = useCounter(metric.value, isInView);

  return (
    <motion.div
      ref={ref}
      variants={compoundFadeIn}
      custom={delay}
      className="text-center px-6 md:px-10"
    >
      <p className="text-3xl md:text-4xl font-bold text-vanta-950 font-[family-name:var(--font-sansita)]">
        {count}{metric.suffix}
      </p>
      <p className="text-xs text-vanta-500 mt-1 font-[family-name:var(--font-inter)]">
        {metric.label}
      </p>
    </motion.div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   GRADIENT SPOTLIGHT HOOK
   ═══════════════════════════════════════════════════════════════ */

function useGradientSpotlight() {
  const ref = useRef<HTMLDivElement>(null);
  const [isHovered, setIsHovered] = useState(false);

  const onMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--mouse-x", `${e.clientX - rect.left}px`);
    el.style.setProperty("--mouse-y", `${e.clientY - rect.top}px`);
    // 3D tilt values
    const xPct = (e.clientX - rect.left) / rect.width;
    const yPct = (e.clientY - rect.top) / rect.height;
    el.style.setProperty("--tilt-x", `${(yPct - 0.5) * -6}deg`);
    el.style.setProperty("--tilt-y", `${(xPct - 0.5) * 6}deg`);
  }, []);

  return { ref, isHovered, setIsHovered, onMouseMove };
}

/* ═══════════════════════════════════════════════════════════════
   CUSTOM CURSOR LABEL
   ═══════════════════════════════════════════════════════════════ */

function CursorLabel({ isVisible }: { isVisible: boolean }) {
  const [portalMounted, setPortalMounted] = useState(false);
  const mouseX = useMotionValue(-100);
  const mouseY = useMotionValue(-100);
  const springX = useSpring(mouseX, { damping: 25, stiffness: 250 });
  const springY = useSpring(mouseY, { damping: 25, stiffness: 250 });

  useEffect(() => { setPortalMounted(true); }, []);

  useEffect(() => {
    function onMove(e: MouseEvent) {
      mouseX.set(e.clientX);
      mouseY.set(e.clientY);
    }
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, [mouseX, mouseY]);

  const cursor = (
    <motion.div
      className="fixed top-0 left-0 z-[9999] pointer-events-none hidden lg:flex items-center justify-center w-[56px] h-[56px] rounded-full bg-vanta-950 text-white text-[10px] font-semibold font-[family-name:var(--font-inter)] uppercase tracking-wider shadow-lg"
      style={{ x: springX, y: springY, translateX: "-50%", translateY: "-50%" }}
      animate={{ scale: isVisible ? 1 : 0, opacity: isVisible ? 1 : 0 }}
      transition={{ duration: 0.2, ease: EASE_PRIMARY }}
    >
      View
    </motion.div>
  );

  if (!portalMounted) return null;
  return createPortal(cursor, document.body);
}

/* ═══════════════════════════════════════════════════════════════
   CSS MOCKUP COMPONENTS
   ═══════════════════════════════════════════════════════════════ */

/* -- Ecommerce Dashboard (Drazzel) — dark themed ---------------- */
function EcommerceDashboardMockup({ animated = false }: { animated?: boolean }) {
  return (
    <div className="w-full h-full flex items-center justify-center p-4 overflow-hidden">
      <div className="w-full max-w-[240px] rounded-lg bg-slate-900 overflow-hidden border border-slate-700/50" style={{ boxShadow: "0 20px 40px -8px rgba(0,0,0,0.3), 0 8px 16px -4px rgba(0,0,0,0.2)" }}>
        <div className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-800 border-b border-slate-700/50">
          <div className="w-1.5 h-1.5 rounded-full bg-red-400/80" />
          <div className="w-1.5 h-1.5 rounded-full bg-amber-400/80" />
          <div className="w-1.5 h-1.5 rounded-full bg-green-400/80" />
          <div className="ml-2 flex-1 h-3 bg-slate-700 rounded max-w-[80px]" />
        </div>
        <div className="flex">
          <div className="w-8 bg-slate-800/80 border-r border-slate-700/30 py-2 flex flex-col items-center gap-2">
            <div className="w-3 h-3 rounded bg-amber-500/40" />
            <div className="w-3 h-3 rounded bg-slate-600" />
            <div className="w-3 h-3 rounded bg-slate-600" />
          </div>
          <div className="flex-1 p-2.5 space-y-2">
            <div className="flex items-center justify-between">
              <div className="h-2 w-16 bg-slate-700 rounded" />
              <div className="h-2 w-8 bg-amber-500/30 rounded" />
            </div>
            <div className="bg-slate-800/60 rounded-lg p-2">
              <svg viewBox="0 0 160 40" className="w-full h-auto">
                <defs>
                  <linearGradient id="ecomGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.4" />
                    <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d="M0 35 Q20 28 40 25 T80 18 T120 12 T160 5 V40 H0 Z" fill="url(#ecomGrad)" className="transition-opacity duration-700" style={{ opacity: animated ? 1 : 0.3 }} />
                <path d="M0 35 Q20 28 40 25 T80 18 T120 12 T160 5" fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="200" className="transition-all duration-1000 ease-out" style={{ strokeDashoffset: animated ? 0 : 200 }} />
              </svg>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <div className="bg-slate-800/60 rounded p-1.5">
                <div className="text-[5px] text-slate-500 mb-1 font-[family-name:var(--font-inter)]">Orders</div>
                <div className="h-2 bg-amber-400/50 rounded transition-all duration-700 ease-out" style={{ width: animated ? '2.5rem' : '0' }} />
              </div>
              <div className="bg-slate-800/60 rounded p-1.5">
                <div className="text-[5px] text-slate-500 mb-1 font-[family-name:var(--font-inter)]">Revenue</div>
                <div className="h-2 bg-emerald-400/40 rounded transition-all duration-700 ease-out delay-150" style={{ width: animated ? '3rem' : '0' }} />
              </div>
            </div>
            {/* Mini product grid */}
            <div className="grid grid-cols-4 gap-1">
              {[0,1,2,3].map((i) => (
                <div key={i} className="aspect-square bg-slate-800/60 rounded transition-all duration-500 ease-out" style={{ opacity: animated ? 1 : 0.3, transform: animated ? "scale(1)" : "scale(0.8)", transitionDelay: `${i * 80}ms` }} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -- Sellvio SaaS Dashboard — dark themed ----------------------- */
function SellvioDashboardMockup({ animated = false }: { animated?: boolean }) {
  return (
    <div className="w-full h-full flex items-center justify-center p-4 overflow-hidden">
      <div className="w-full max-w-[260px] rounded-lg bg-slate-900 overflow-hidden border border-slate-700/50" style={{ boxShadow: "0 20px 40px -8px rgba(0,0,0,0.3), 0 8px 16px -4px rgba(0,0,0,0.2)" }}>
        {/* Browser chrome */}
        <div className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-800 border-b border-slate-700/50">
          <div className="w-1.5 h-1.5 rounded-full bg-red-400/80" />
          <div className="w-1.5 h-1.5 rounded-full bg-amber-400/80" />
          <div className="w-1.5 h-1.5 rounded-full bg-green-400/80" />
          <div className="ml-2 flex-1 h-3 bg-slate-700 rounded max-w-[90px] flex items-center px-1.5">
            <span className="text-[4px] text-slate-400 font-[family-name:var(--font-inter)]">app.sellvio.com</span>
          </div>
        </div>
        <div className="flex">
          {/* Sidebar */}
          <div className="w-8 bg-slate-800/80 border-r border-slate-700/30 py-2 flex flex-col items-center gap-2">
            <div className="w-3.5 h-3.5 rounded bg-blue-500/50" />
            <div className="w-3 h-3 rounded bg-slate-600" />
            <div className="w-3 h-3 rounded bg-slate-600" />
            <div className="w-3 h-3 rounded bg-slate-600" />
            <div className="mt-auto w-3 h-3 rounded bg-slate-600" />
          </div>
          {/* Main content */}
          <div className="flex-1 p-2 space-y-1.5">
            {/* Channel indicators */}
            <div className="flex items-center gap-1.5 mb-1">
              <div className="flex items-center gap-0.5">
                <div className="w-1.5 h-1.5 rounded-full bg-[#FF9900]" />
                <span className="text-[3.5px] text-slate-500 font-[family-name:var(--font-inter)]">AMZ</span>
              </div>
              <div className="flex items-center gap-0.5">
                <div className="w-1.5 h-1.5 rounded-full bg-[#2874F0]" />
                <span className="text-[3.5px] text-slate-500 font-[family-name:var(--font-inter)]">FLK</span>
              </div>
              <div className="flex items-center gap-0.5">
                <div className="w-1.5 h-1.5 rounded-full bg-[#96BF48]" />
                <span className="text-[3.5px] text-slate-500 font-[family-name:var(--font-inter)]">SHP</span>
              </div>
              <div className="flex items-center gap-0.5">
                <div className="w-1.5 h-1.5 rounded-full bg-[#7C3AED]" />
                <span className="text-[3.5px] text-slate-500 font-[family-name:var(--font-inter)]">ONDC</span>
              </div>
              {/* Sync pulse */}
              <div className="ml-auto flex items-center gap-0.5">
                <div className="relative w-1.5 h-1.5">
                  <div className="absolute inset-0 rounded-full bg-emerald-400" />
                  {animated && <div className="absolute inset-0 rounded-full bg-emerald-400 animate-ping" />}
                </div>
                <span className="text-[3.5px] text-emerald-400 font-[family-name:var(--font-inter)]">Synced</span>
              </div>
            </div>
            {/* Stat cards */}
            <div className="grid grid-cols-3 gap-1">
              <div className="bg-slate-800/60 rounded p-1.5">
                <div className="text-[4px] text-slate-500 mb-0.5 font-[family-name:var(--font-inter)]">Orders</div>
                <div className="text-[7px] font-bold text-white font-[family-name:var(--font-inter)]">2,847</div>
                <div className="h-1 mt-1 bg-blue-500/30 rounded overflow-hidden">
                  <div className="h-full bg-blue-400 rounded transition-all duration-700 ease-out" style={{ width: animated ? '75%' : '0%' }} />
                </div>
              </div>
              <div className="bg-slate-800/60 rounded p-1.5">
                <div className="text-[4px] text-slate-500 mb-0.5 font-[family-name:var(--font-inter)]">Inventory</div>
                <div className="text-[7px] font-bold text-white font-[family-name:var(--font-inter)]">98.2%</div>
                <div className="h-1 mt-1 bg-emerald-500/30 rounded overflow-hidden">
                  <div className="h-full bg-emerald-400 rounded transition-all duration-700 ease-out delay-100" style={{ width: animated ? '98%' : '0%' }} />
                </div>
              </div>
              <div className="bg-slate-800/60 rounded p-1.5">
                <div className="text-[4px] text-slate-500 mb-0.5 font-[family-name:var(--font-inter)]">Revenue</div>
                <div className="text-[7px] font-bold text-white font-[family-name:var(--font-inter)]">₹4.2L</div>
                <div className="h-1 mt-1 bg-amber-500/30 rounded overflow-hidden">
                  <div className="h-full bg-amber-400 rounded transition-all duration-700 ease-out delay-200" style={{ width: animated ? '65%' : '0%' }} />
                </div>
              </div>
            </div>
            {/* Mini order table */}
            <div className="bg-slate-800/40 rounded p-1.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[4px] text-slate-400 font-[family-name:var(--font-inter)]">Recent Orders</span>
                <span className="text-[3.5px] text-blue-400 font-[family-name:var(--font-inter)]">View all</span>
              </div>
              {[
                { color: "#FF9900", id: "#AMZ-4821", status: "Shipped", statusColor: "text-emerald-400" },
                { color: "#2874F0", id: "#FLK-1293", status: "Processing", statusColor: "text-blue-400" },
                { color: "#96BF48", id: "#SHP-0847", status: "Delivered", statusColor: "text-emerald-400" },
                { color: "#7C3AED", id: "#OND-0231", status: "New", statusColor: "text-amber-400" },
              ].map((order, i) => (
                <div
                  key={i}
                  className="flex items-center gap-1.5 transition-all duration-500 ease-out"
                  style={{ opacity: animated ? 1 : 0.3, transform: animated ? "translateX(0)" : "translateX(-4px)", transitionDelay: `${i * 80}ms` }}
                >
                  <div className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: order.color }} />
                  <span className="text-[4px] text-slate-300 font-[family-name:var(--font-inter)] flex-1">{order.id}</span>
                  <span className={`text-[3.5px] font-[family-name:var(--font-inter)] ${order.statusColor}`}>{order.status}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -- PayKit Fintech Phone — pure CSS screen ---------------------- */
function PayKitPhoneMockup({ animated = false }: { animated?: boolean }) {
  return (
    <div className="w-full h-full flex items-center justify-center p-4 overflow-hidden">
      <div
        className="relative w-[140px] lg:w-[170px] rounded-[1.6rem] bg-slate-950 p-[3px] shadow-2xl"
        style={{ boxShadow: "0 30px 60px -12px rgba(0,0,0,0.35), 0 15px 30px -8px rgba(0,0,0,0.2)" }}
      >
        {/* Notch */}
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-14 h-[14px] bg-slate-950 rounded-b-xl z-20 flex items-center justify-center gap-2">
          <div className="w-1.5 h-1.5 rounded-full bg-slate-700" />
          <div className="w-5 h-[3px] rounded-full bg-slate-700" />
        </div>
        {/* Screen */}
        <div className="rounded-[1.4rem] overflow-hidden relative aspect-[9/19.5]" style={{ background: "linear-gradient(135deg, #7C3AED, #4F46E5, #6366F1)" }}>
          <div className="p-3 pt-6 h-full flex flex-col">
            {/* Greeting */}
            <div className="flex items-center justify-between mb-3">
              <div>
                <div className="text-[5px] text-white/60 font-[family-name:var(--font-inter)]">Good morning</div>
                <div className="text-[7px] font-bold text-white font-[family-name:var(--font-inter)]">Abhishek</div>
              </div>
              <div className="w-5 h-5 rounded-full bg-white/20 border border-white/30" />
            </div>
            {/* Glassmorphism balance card */}
            <div
              className="rounded-xl p-2.5 mb-3 border border-white/20 transition-all duration-700"
              style={{
                background: "rgba(255,255,255,0.12)",
                backdropFilter: "blur(12px)",
                opacity: animated ? 1 : 0.5,
                transform: animated ? "scale(1)" : "scale(0.95)",
              }}
            >
              <div className="text-[4px] text-white/50 font-[family-name:var(--font-inter)]">Total Balance</div>
              <div className="text-[11px] font-bold text-white font-[family-name:var(--font-inter)] mt-0.5">₹24,500.00</div>
              {/* Action icons */}
              <div className="flex items-center gap-2 mt-2">
                {["Send", "Receive", "Scan", "Pay"].map((label, i) => (
                  <div
                    key={label}
                    className="flex flex-col items-center gap-0.5 transition-all duration-500"
                    style={{ opacity: animated ? 1 : 0, transform: animated ? "translateY(0)" : "translateY(4px)", transitionDelay: `${i * 100 + 200}ms` }}
                  >
                    <div className="w-4 h-4 rounded-full bg-white/15 border border-white/20" />
                    <span className="text-[3.5px] text-white/70 font-[family-name:var(--font-inter)]">{label}</span>
                  </div>
                ))}
              </div>
            </div>
            {/* Transactions */}
            <div className="text-[5px] text-white/80 font-semibold font-[family-name:var(--font-inter)] mb-1.5">Recent Transactions</div>
            <div className="space-y-1.5 flex-1">
              {[
                { name: "Amazon Pay", amount: "-₹1,299", color: "#FF9900", isDebit: true },
                { name: "Salary Credit", amount: "+₹45,000", color: "#34D399", isDebit: false },
                { name: "Swiggy", amount: "-₹432", color: "#FC8019", isDebit: true },
              ].map((txn, i) => (
                <div
                  key={i}
                  className="flex items-center gap-1.5 rounded-lg p-1.5 transition-all duration-500"
                  style={{
                    background: "rgba(255,255,255,0.06)",
                    opacity: animated ? 1 : 0.3,
                    transform: animated ? "translateX(0)" : "translateX(-6px)",
                    transitionDelay: `${i * 100 + 400}ms`,
                  }}
                >
                  <div className="w-4 h-4 rounded-full flex items-center justify-center" style={{ backgroundColor: `${txn.color}30` }}>
                    <div className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: txn.color }} />
                  </div>
                  <span className="text-[4.5px] text-white/80 font-[family-name:var(--font-inter)] flex-1">{txn.name}</span>
                  <span className={`text-[4.5px] font-semibold font-[family-name:var(--font-inter)] ${txn.isDebit ? "text-white/60" : "text-emerald-400"}`}>{txn.amount}</span>
                </div>
              ))}
            </div>
            {/* Bottom nav */}
            <div className="flex items-center justify-around pt-2 mt-auto border-t border-white/10">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className={`w-3 h-3 rounded ${i === 0 ? "bg-white/40" : "bg-white/15"}`} />
              ))}
            </div>
          </div>
        </div>
        {/* Home indicator */}
        <div className="absolute bottom-[5px] left-1/2 -translate-x-1/2 w-10 h-[3px] rounded-full bg-slate-600 z-20" />
      </div>
    </div>
  );
}

/* -- Car Wash Booking (Minzo) — phone mockup -------------------- */
/* Phone mockup with cycling images */
function CyclingPhone({ images, alt, size, rotate, delay: enterDelay, interval }: {
  images: string[]; alt: string; size: "sm" | "lg"; rotate?: number; delay?: number; interval: number;
}) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setIndex((prev) => (prev + 1) % images.length);
    }, interval);
    return () => clearInterval(timer);
  }, [images.length, interval]);

  const isLg = size === "lg";
  const w = isLg ? "w-[160px] lg:w-[200px]" : "w-[120px] lg:w-[150px]";
  const radius = isLg ? "rounded-[1.6rem]" : "rounded-[1.4rem]";
  const innerRadius = isLg ? "rounded-[1.4rem]" : "rounded-[1.2rem]";
  const notchW = isLg ? "w-16 h-[14px]" : "w-12 h-[12px]";
  const notchRadius = isLg ? "rounded-b-xl" : "rounded-b-lg";

  return (
    <motion.div
      className={`relative ${w} ${radius} bg-slate-950 p-[3px] shadow-2xl ${isLg ? "z-10" : "hidden md:block"}`}
      style={{
        boxShadow: isLg
          ? "0 30px 60px -12px rgba(0,0,0,0.35), 0 15px 30px -8px rgba(0,0,0,0.2)"
          : "0 20px 40px -10px rgba(0,0,0,0.3)",
        transform: rotate ? `rotate(${rotate}deg) translateY(20px)` : undefined,
      }}
      initial={!isLg ? { opacity: 0, x: rotate && rotate < 0 ? -30 : 30 } : undefined}
      animate={isLg ? { y: [0, -8, 0] } : { opacity: 0.85, x: 0 }}
      transition={isLg
        ? { duration: 4, ease: "easeInOut", repeat: Infinity }
        : { duration: 0.8, delay: enterDelay ?? 0.3 }
      }
    >
      {/* Notch */}
      <div className={`absolute top-0 left-1/2 -translate-x-1/2 ${notchW} bg-slate-950 ${notchRadius} z-20 flex items-center justify-center gap-2`}>
        <div className="w-1.5 h-1.5 rounded-full bg-slate-700" />
        <div className={`${isLg ? "w-6" : "w-4"} h-[3px] rounded-full bg-slate-700`} />
      </div>
      {/* Screen with crossfade */}
      <div className={`${innerRadius} overflow-hidden relative aspect-[9/19.5]`}>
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
              sizes={isLg ? "200px" : "150px"}
            />
          </motion.div>
        </AnimatePresence>
      </div>
      {/* Home indicator */}
      {isLg && (
        <div className="absolute bottom-[5px] left-1/2 -translate-x-1/2 w-10 h-[3px] rounded-full bg-slate-600 z-20" />
      )}
    </motion.div>
  );
}

function StaticPhone({ src, alt, size, rotate, enterDelay }: {
  src: string; alt: string; size: "sm" | "lg"; rotate?: number; enterDelay?: number;
}) {
  const isLg = size === "lg";
  const w = isLg ? "w-[160px] lg:w-[200px]" : "w-[120px] lg:w-[150px]";
  const radius = isLg ? "rounded-[1.6rem]" : "rounded-[1.4rem]";
  const innerRadius = isLg ? "rounded-[1.4rem]" : "rounded-[1.2rem]";
  const notchW = isLg ? "w-16 h-[14px]" : "w-12 h-[12px]";
  const notchRadius = isLg ? "rounded-b-xl" : "rounded-b-lg";

  return (
    <motion.div
      className={`relative ${w} ${radius} bg-slate-950 p-[3px] shadow-2xl ${isLg ? "z-10" : "hidden md:block"}`}
      style={{
        boxShadow: isLg
          ? "0 30px 60px -12px rgba(0,0,0,0.35), 0 15px 30px -8px rgba(0,0,0,0.2)"
          : "0 20px 40px -10px rgba(0,0,0,0.3)",
        transform: rotate ? `rotate(${rotate}deg) translateY(20px)` : undefined,
      }}
      initial={!isLg ? { opacity: 0, x: rotate && rotate < 0 ? -30 : 30 } : undefined}
      animate={isLg ? { y: [0, -8, 0] } : { opacity: 0.85, x: 0 }}
      transition={isLg
        ? { duration: 4, ease: "easeInOut", repeat: Infinity }
        : { duration: 0.8, delay: enterDelay ?? 0.3 }
      }
    >
      <div className={`absolute top-0 left-1/2 -translate-x-1/2 ${notchW} bg-slate-950 ${notchRadius} z-20 flex items-center justify-center gap-2`}>
        <div className="w-1.5 h-1.5 rounded-full bg-slate-700" />
        <div className={`${isLg ? "w-6" : "w-4"} h-[3px] rounded-full bg-slate-700`} />
      </div>
      <div className={`${innerRadius} overflow-hidden relative aspect-[9/19.5]`}>
        <Image src={src} alt={alt} fill className="object-cover object-top" sizes={isLg ? "200px" : "150px"} />
      </div>
      {isLg && (
        <div className="absolute bottom-[5px] left-1/2 -translate-x-1/2 w-10 h-[3px] rounded-full bg-slate-600 z-20" />
      )}
    </motion.div>
  );
}

function HeroPhoneMockup({ images, alt }: { images: string[]; alt: string }) {
  return (
    <div className="w-full h-full flex items-center justify-center p-4 lg:p-8 gap-3 lg:gap-5">
      {images[1] && (
        <StaticPhone src={images[1]} alt={`${alt} screen 2`} size="sm" rotate={-6} enterDelay={0.3} />
      )}
      <StaticPhone src={images[0]} alt={`${alt} screen 1`} size="lg" />
      {images[2] && (
        <StaticPhone src={images[2]} alt={`${alt} screen 3`} size="sm" rotate={6} enterDelay={0.3} />
      )}
    </div>
  );
}

function getMockup(id: string, animated: boolean, isHero = false): React.ReactNode {
  switch (id) {
    case "stepzsync":
      return isHero
        ? <HeroPhoneMockup images={[
            "/images/case-studies/stepzsync-4.jpg",
            "/images/case-studies/stepzsync-3.jpg",
            "/images/case-studies/stepzsync-5.jpg",
          ]} alt="StepzSync" />
        : (
          <div className="w-full h-full flex items-center justify-center p-4 lg:p-6">
            <CyclingPhone
              images={["/images/case-studies/stepzsync.jpg"]}
              alt="StepzSync"
              size="lg"
              interval={3000}
            />
          </div>
        );
    case "sellvio": return <SellvioDashboardMockup animated={animated} />;
    case "paykit": return (
      <div className="w-full h-full flex items-center justify-center p-4 lg:p-6">
        <CyclingPhone
          images={[
            "/images/case-studies/paykit.png",
            "/images/case-studies/paykit-2.png",
            "/images/case-studies/paykit-3.png",
            "/images/case-studies/paykit-5.png",
          ]}
          alt="PayKit"
          size="lg"
          interval={3500}
        />
      </div>
    );
    case "drazzel": return <EcommerceDashboardMockup animated={animated} />;
    case "vehicleduniya": return (
      <div className="w-full h-full flex items-center justify-center p-4 lg:p-6">
        <CyclingPhone
          images={[
            "/images/case-studies/vehicleduniya.jpg",
            "/images/case-studies/vehicleduniya-2.jpg",
            "/images/case-studies/vehicleduniya-3.jpg",
            "/images/case-studies/vehicleduniya-4.jpg",
            "/images/case-studies/vehicleduniya-5.jpg",
          ]}
          alt="Vehicle Duniya"
          size="lg"
          interval={3500}
        />
      </div>
    );
    case "izumi": return (
      <div className="w-full h-full flex items-center justify-center p-4 lg:p-6">
        <CyclingPhone
          images={[
            "/images/case-studies/izumi.jpg",
            "/images/case-studies/izumi-2.jpg",
            "/images/case-studies/izumi-3.jpg",
          ]}
          alt="Izumi dashboard"
          size="lg"
          interval={4000}
        />
      </div>
    );
    case "minzo": return (
      <div className="w-full h-full flex items-center justify-center p-4 lg:p-6">
        <CyclingPhone
          images={[
            "/images/case-studies/minzo.jpg",
            "/images/case-studies/minzo-2.jpg",
            "/images/case-studies/minzo-3.jpg",
          ]}
          alt="Minzo Carewash"
          size="lg"
          interval={3500}
        />
      </div>
    );
    default: return null;
  }
}

/* ═══════════════════════════════════════════════════════════════
   BENTO CARD COMPONENT
   ═══════════════════════════════════════════════════════════════ */

function BentoCard({
  study,
  index,
  isHighlighted,
  useGridArea = false,
}: {
  study: CaseStudy;
  index: number;
  isHighlighted: boolean;
  useGridArea?: boolean;
}) {
  const { ref, isHovered, setIsHovered, onMouseMove } = useGradientSpotlight();
  const router = useRouter();
  const animateState = useAnimationTrigger();
  const [isPulsing, setIsPulsing] = useState(false);
  const prevHighlighted = useRef(isHighlighted);

  // Scale pulse when card becomes highlighted via filter
  useEffect(() => {
    if (isHighlighted && !prevHighlighted.current) {
      setIsPulsing(true);
      const timer = setTimeout(() => setIsPulsing(false), 400);
      return () => clearTimeout(timer);
    }
    prevHighlighted.current = isHighlighted;
  }, [isHighlighted]);

  const isWide = study.gridSize === "wide";
  const isTall = study.gridSize === "tall";

  // Grid area name
  const areaName = study.id;

  return (
    <motion.div
      ref={ref}
      variants={{
        hidden: { opacity: 0, y: 40, scale: 0.96 },
        visible: {
          opacity: 1,
          y: 0,
          scale: 1,
          transition: { duration: 0.6, ease: EASE_PRIMARY, delay: index * 0.12 + 0.3 },
        },
      }}
      initial="hidden"
      animate={animateState}
      whileHover={{ y: -4 }}
      transition={{ duration: 0.3, ease: EASE_PRIMARY }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onClick={() => router.push(`/work/${study.id}`)}
      onMouseMove={onMouseMove}
      className={cn(
        "rounded-[1.5rem] overflow-hidden border backdrop-blur-md shadow-lg shadow-black/6 group cursor-pointer relative",
        "transition-[border-color,opacity] duration-300",
        isHovered ? "border-white/50" : "border-white/30",
        !isHighlighted && "opacity-40",
      )}
      style={{
        backgroundColor: `${study.color}CC`,
        gridArea: useGridArea ? areaName : undefined,
        perspective: "800px",
        transform: isHovered ? "perspective(800px) rotateX(var(--tilt-x, 0deg)) rotateY(var(--tilt-y, 0deg))" : undefined,
        transition: isHovered ? undefined : "transform 0.3s ease-out",
      }}
    >
      {/* Gradient spotlight overlay */}
      <div
        className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none z-10 rounded-[1.5rem]"
        style={{
          background: "radial-gradient(600px circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(255,255,255,0.15), transparent 40%)",
        }}
      />
      {/* Pulse wrapper — scales independently of Framer Motion variant animations */}
      <div
        className="transition-transform duration-200 h-full"
        style={{ transform: isPulsing ? "scale(1.02)" : "scale(1)" }}
      >

      {/* Metric badge — top right */}
      {study.metrics[0] && (
        <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5 bg-white/80 backdrop-blur-sm rounded-full px-3 py-1.5 shadow-sm border border-white/60">
          {study.metricIcon && <span className="text-xs">{study.metricIcon}</span>}
          <span className="text-[10px] font-semibold text-vanta-800 font-[family-name:var(--font-inter)]">
            {study.metrics[0].value} {study.metrics[0].label}
          </span>
        </div>
      )}

      {/* Card content */}
      {isWide ? (
        /* Wide card: horizontal layout */
        <div className="grid grid-cols-5 h-full">
          <div className="col-span-3 p-5 md:p-6 pt-12 flex flex-col justify-center relative z-20">
            <span className="inline-flex w-fit text-[10px] font-semibold uppercase tracking-wider text-sky-600 bg-sky-500/10 border border-sky-500/20 rounded-full px-2.5 py-0.5 mb-3 font-[family-name:var(--font-inter)]">
              {study.category}
            </span>
            <h3 className="text-lg md:text-xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-2 leading-tight">
              {study.title}
            </h3>
            <p className="text-[11px] md:text-xs text-vanta-600 leading-relaxed mb-3 font-[family-name:var(--font-inter)]">
              {study.description}
            </p>
            {/* Metrics row */}
            <div className="flex items-center gap-3 mb-3">
              {study.metrics.map((m, i) => (
                <div key={i} className="flex items-center gap-1">
                  <span className="w-1 h-1 rounded-full bg-sky-400" />
                  <span className="text-[11px] font-[family-name:var(--font-inter)]">
                    <span className="font-semibold text-vanta-900">{m.value}</span>{" "}
                    <span className="text-vanta-500">{m.label}</span>
                  </span>
                </div>
              ))}
            </div>
            {/* Tag pills */}
            <div className="flex flex-wrap gap-1.5 mb-4">
              {study.tags.map((tag) => (
                <span key={tag} className="text-[9px] font-medium text-vanta-500 bg-white/50 border border-white/60 rounded-full px-2.5 py-0.5 font-[family-name:var(--font-inter)]">
                  {tag}
                </span>
              ))}
            </div>
            {study.role && (
              <p className="text-[10px] text-vanta-500 mb-2.5 font-[family-name:var(--font-inter)] leading-snug">
                <span className="font-semibold text-vanta-700">My role:</span> {study.role}
              </p>
            )}
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-1.5 text-xs font-medium text-sky-600 group-hover:text-sky-700 transition-colors font-[family-name:var(--font-inter)]">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
                View case study
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" className="transition-transform duration-300 group-hover:translate-x-1">
                  <path d="M3 8h10m0 0L9 4m4 4L9 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              {study.liveUrl && (
                <a
                  href={study.liveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-vanta-500 hover:text-vanta-900 transition-colors font-[family-name:var(--font-inter)]"
                >
                  {study.liveLabel || "Live"}
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                    <path d="M6 3h7v7M13 3L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </a>
              )}
            </div>
          </div>
          <div className="col-span-2 relative overflow-hidden min-h-[200px] md:min-h-[240px]">
            <motion.div
              className="h-full"
              animate={isHovered ? { scale: 1.05 } : { scale: 1 }}
              transition={{ duration: 0.4, ease: EASE_PRIMARY }}
            >
              {getMockup(study.id, isHovered)}
            </motion.div>
          </div>
        </div>
      ) : isTall ? (
        /* Tall card: vertical layout with more mockup space */
        <div className="flex flex-col h-full">
          <div className="p-5 md:p-6 pt-12 relative z-20">
            <span className="inline-flex w-fit text-[10px] font-semibold uppercase tracking-wider text-sky-600 bg-sky-500/10 border border-sky-500/20 rounded-full px-2.5 py-0.5 mb-3 font-[family-name:var(--font-inter)]">
              {study.category}
            </span>
            <h3 className="text-lg md:text-xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-2 leading-tight">
              {study.title}
            </h3>
            <p className="text-[11px] md:text-xs text-vanta-600 leading-relaxed mb-3 font-[family-name:var(--font-inter)]">
              {study.description}
            </p>
            {/* Metrics row */}
            <div className="flex flex-col gap-1.5 mb-3">
              {study.metrics.map((m, i) => (
                <div key={i} className="flex items-center gap-1">
                  <span className="w-1 h-1 rounded-full bg-sky-400" />
                  <span className="text-[11px] font-[family-name:var(--font-inter)]">
                    <span className="font-semibold text-vanta-900">{m.value}</span>{" "}
                    <span className="text-vanta-500">{m.label}</span>
                  </span>
                </div>
              ))}
            </div>
            {/* Tag pills */}
            <div className="flex flex-wrap gap-1.5 mb-3">
              {study.tags.map((tag) => (
                <span key={tag} className="text-[9px] font-medium text-vanta-500 bg-white/50 border border-white/60 rounded-full px-2.5 py-0.5 font-[family-name:var(--font-inter)]">
                  {tag}
                </span>
              ))}
            </div>
            {study.role && (
              <p className="text-[10px] text-vanta-500 mb-2.5 font-[family-name:var(--font-inter)] leading-snug">
                <span className="font-semibold text-vanta-700">My role:</span> {study.role}
              </p>
            )}
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-1.5 text-xs font-medium text-sky-600 group-hover:text-sky-700 transition-colors font-[family-name:var(--font-inter)]">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
                View case study
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" className="transition-transform duration-300 group-hover:translate-x-1">
                  <path d="M3 8h10m0 0L9 4m4 4L9 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              {study.liveUrl && (
                <a
                  href={study.liveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-vanta-500 hover:text-vanta-900 transition-colors font-[family-name:var(--font-inter)]"
                >
                  {study.liveLabel || "Live"}
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                    <path d="M6 3h7v7M13 3L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </a>
              )}
            </div>
          </div>
          <div className="flex-1 relative overflow-hidden min-h-[220px]">
            <motion.div
              className="h-full"
              animate={isHovered ? { scale: 1.05 } : { scale: 1 }}
              transition={{ duration: 0.4, ease: EASE_PRIMARY }}
            >
              {getMockup(study.id, isHovered)}
            </motion.div>
          </div>
        </div>
      ) : (
        /* Standard card: compact vertical */
        <div className="flex flex-col h-full">
          <div className="p-5 pt-12 relative z-20">
            <span className="inline-flex w-fit text-[10px] font-semibold uppercase tracking-wider text-sky-600 bg-sky-500/10 border border-sky-500/20 rounded-full px-2.5 py-0.5 mb-3 font-[family-name:var(--font-inter)]">
              {study.category}
            </span>
            <h3 className="text-lg font-[family-name:var(--font-sansita)] text-vanta-950 mb-2 leading-tight">
              {study.title}
            </h3>
            <p className="text-[11px] text-vanta-600 leading-relaxed mb-3 font-[family-name:var(--font-inter)] line-clamp-3">
              {study.description}
            </p>
            {/* Metrics row */}
            <div className="flex flex-col gap-1.5 mb-3">
              {study.metrics.map((m, i) => (
                <div key={i} className="flex items-center gap-1">
                  <span className="w-1 h-1 rounded-full bg-sky-400" />
                  <span className="text-[11px] font-[family-name:var(--font-inter)]">
                    <span className="font-semibold text-vanta-900">{m.value}</span>{" "}
                    <span className="text-vanta-500">{m.label}</span>
                  </span>
                </div>
              ))}
            </div>
            {/* Tag pills */}
            <div className="flex flex-wrap gap-1.5 mb-3">
              {study.tags.map((tag) => (
                <span key={tag} className="text-[9px] font-medium text-vanta-500 bg-white/50 border border-white/60 rounded-full px-2.5 py-0.5 font-[family-name:var(--font-inter)]">
                  {tag}
                </span>
              ))}
            </div>
            {study.role && (
              <p className="text-[10px] text-vanta-500 mb-2.5 font-[family-name:var(--font-inter)] leading-snug">
                <span className="font-semibold text-vanta-700">My role:</span> {study.role}
              </p>
            )}
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-1.5 text-xs font-medium text-sky-600 group-hover:text-sky-700 transition-colors font-[family-name:var(--font-inter)]">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
                View case study
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" className="transition-transform duration-300 group-hover:translate-x-1">
                  <path d="M3 8h10m0 0L9 4m4 4L9 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              {study.liveUrl && (
                <a
                  href={study.liveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-vanta-500 hover:text-vanta-900 transition-colors font-[family-name:var(--font-inter)]"
                >
                  {study.liveLabel || "Live"}
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                    <path d="M6 3h7v7M13 3L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </a>
              )}
            </div>
          </div>
          <div className="flex-1 relative overflow-hidden min-h-[180px]">
            <motion.div
              className="h-full"
              animate={isHovered ? { scale: 1.05 } : { scale: 1 }}
              transition={{ duration: 0.4, ease: EASE_PRIMARY }}
            >
              {getMockup(study.id, isHovered)}
            </motion.div>
          </div>
        </div>
      )}

      {/* Metric peek overlay */}
      <AnimatePresence>
        {isHovered && study.metrics[0] && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.3, ease: EASE_PRIMARY }}
            className="absolute bottom-0 left-0 right-0 z-30 px-5 py-3"
          >
            <p className="text-[11px] font-medium text-vanta-700 font-[family-name:var(--font-inter)] bg-white/60 backdrop-blur-sm rounded-full px-3 py-1 w-fit">
              {study.metricIcon && <span className="mr-1.5">{study.metricIcon}</span>}
              {study.metrics[0].value} {study.metrics[0].label}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
      </div>{/* end pulse wrapper */}
    </motion.div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   BENTO GRID WRAPPER
   ═══════════════════════════════════════════════════════════════ */

function BentoGrid({
  studies,
  isHighlighted,
  onHoverChange,
}: {
  studies: CaseStudy[];
  isHighlighted: (study: CaseStudy) => boolean;
  onHoverChange: (visible: boolean) => void;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [isLg, setIsLg] = useState(false);
  const [isMd, setIsMd] = useState(false);

  useEffect(() => {
    const mqLg = window.matchMedia("(min-width: 1024px)");
    const mqMd = window.matchMedia("(min-width: 768px)");
    const update = () => {
      setIsLg(mqLg.matches);
      setIsMd(mqMd.matches);
    };
    update();
    mqLg.addEventListener("change", update);
    mqMd.addEventListener("change", update);
    return () => {
      mqLg.removeEventListener("change", update);
      mqMd.removeEventListener("change", update);
    };
  }, []);

  const gridStyle: React.CSSProperties = isLg
    ? {
        display: "grid",
        gap: "1.25rem",
        marginTop: "1.25rem",
        gridTemplateColumns: "repeat(3, 1fr)",
        gridTemplateAreas: `"drazzel drazzel stepzsync" "vehicleduniya izumi stepzsync" "minzo minzo paykit"`,
        gridAutoRows: "minmax(220px, auto)",
      }
    : isMd
      ? {
          display: "grid",
          gap: "1.25rem",
          marginTop: "1.25rem",
          gridTemplateColumns: "repeat(2, 1fr)",
        }
      : {
          display: "grid",
          gap: "1.25rem",
          marginTop: "1.25rem",
          gridTemplateColumns: "1fr",
        };

  return (
    <div
      ref={gridRef}
      style={gridStyle}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
    >
      {studies.map((study, i) => (
        <BentoCard
          key={study.id}
          study={study}
          index={i}
          isHighlighted={isHighlighted(study)}
          useGridArea={isLg}
        />
      ))}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   MAIN SECTION
   ═══════════════════════════════════════════════════════════════ */

export function CaseStudiesSection() {
  const heroRouter = useRouter();
  const hero = caseStudies.find((s) => s.featured) || caseStudies[0];
  const bentoStudies = caseStudies.filter((s) => s.id !== hero.id);

  const [activeFilter, setActiveFilter] = useState("all");
  const [cursorVisible, setCursorVisible] = useState(false);

  // Determine which cards are highlighted
  const isHighlighted = useCallback(
    (study: CaseStudy) => {
      if (activeFilter === "all") return true;
      return study.filterCategory === activeFilter;
    },
    [activeFilter]
  );

  return (
    <section id="work" className="min-h-screen py-20 md:py-28 relative overflow-hidden flex flex-col justify-center">
      {/* Decorative cloud */}
      <div className="absolute top-40 -right-20 opacity-20 pointer-events-none">
        <div className="w-[200px] h-[60px] bg-white rounded-[30px] blur-[1px]" />
      </div>

      {/* Custom cursor */}
      <CursorLabel isVisible={cursorVisible} />

      <Container className="relative z-10">
        {/* ── Section Intro ──────────────────────────────── */}
        <div className="text-center mb-10 md:mb-14 max-w-3xl mx-auto">
          <FadeIn>
            <span className="inline-block text-[11px] font-semibold uppercase tracking-[0.15em] text-sky-500 mb-4 font-[family-name:var(--font-inter)]">
              Selected Work
            </span>
          </FadeIn>
          <TextReveal
            text="Real products, live in the world. Designed and built end to end."
            as="h2"
            className="text-3xl md:text-4xl lg:text-5xl text-vanta-950 leading-[1.1] tracking-tight"
          />
          <FadeIn delay={0.2}>
            <div className="mt-6 flex items-center justify-center gap-4 md:gap-6 flex-wrap">
              {TRUST_METRICS.map((m) => (
                <TrustMetricInline key={m.label} metric={m} />
              ))}
            </div>
          </FadeIn>
        </div>

        {/* ── Filter Tabs ────────────────────────────────── */}
        <FadeIn delay={0.15}>
          <div className="flex items-center justify-center gap-2 mb-8 flex-wrap">
            {FILTER_CATEGORIES.map((cat) => (
              <button
                key={cat.value}
                onClick={() => setActiveFilter(cat.value)}
                className={cn(
                  "text-[11px] font-medium px-4 py-1.5 rounded-full border transition-all duration-300 font-[family-name:var(--font-inter)]",
                  activeFilter === cat.value
                    ? "bg-sky-500 text-white border-sky-500"
                    : "bg-transparent text-vanta-500 border-vanta-200 hover:border-vanta-400 hover:text-vanta-700"
                )}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </FadeIn>

        {/* ── Hero Card (Story-driven) ───────────────────── */}
        <FadeIn>
          <motion.div
            whileHover={{ y: -6 }}
            transition={{ duration: 0.3, ease: EASE_PRIMARY }}
            onMouseEnter={() => setCursorVisible(true)}
            onMouseLeave={() => setCursorVisible(false)}
            onClick={() => heroRouter.push(`/work/${hero.id}`)}
            className={cn(
              "grid lg:grid-cols-12 rounded-[1.5rem] overflow-hidden border backdrop-blur-md shadow-xl shadow-black/8 group cursor-pointer transition-all duration-300",
              "border-white/30 hover:border-white/50",
              !isHighlighted(hero) && "opacity-40",
            )}
            style={{ backgroundColor: `${hero.color}CC`, perspective: "1200px" }}
          >
            {/* Content — left */}
            <div className="lg:col-span-5 p-8 md:p-10 lg:p-12 flex flex-col justify-center">
              <div className="flex items-center gap-2 mb-5 flex-wrap">
                <span className="inline-flex items-center w-fit text-[11px] font-semibold uppercase tracking-wider text-sky-600 bg-sky-500/10 border border-sky-500/20 rounded-full px-3 py-1 font-[family-name:var(--font-inter)]">
                  {hero.category}
                </span>
                {hero.id === "sellvio" && (
                  <span className="inline-flex items-center gap-1.5 w-fit text-[10px] font-semibold uppercase tracking-wider text-emerald-600 bg-emerald-500/10 border border-emerald-500/20 rounded-full px-2.5 py-0.5 font-[family-name:var(--font-inter)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    Building Now
                  </span>
                )}
              </div>
              <h3 className="text-3xl md:text-4xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-4 leading-tight">
                {hero.title}
              </h3>

              {/* Challenge block */}
              {hero.challenge && (
                <div className="mb-5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-vanta-400 mb-1.5 font-[family-name:var(--font-inter)]">
                    Challenge
                  </p>
                  <p className="text-[13px] text-vanta-600 leading-relaxed font-[family-name:var(--font-inter)]">
                    {hero.challenge}
                  </p>
                </div>
              )}

              {/* Outcome block */}
              <div className="mb-6">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-vanta-400 mb-2 font-[family-name:var(--font-inter)]">
                  Outcome
                </p>
                <div className="space-y-1.5">
                  {hero.metrics.map((m) => (
                    <div key={m.label} className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-sky-500 flex-shrink-0" />
                      <p className="text-sm text-vanta-700 font-[family-name:var(--font-inter)]">
                        <span className="font-bold text-vanta-950">{m.value}</span>{" "}
                        {m.label}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {/* My role — the solo differentiator */}
              {hero.role && (
                <div className="mb-5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-vanta-400 mb-1.5 font-[family-name:var(--font-inter)]">
                    My role
                  </p>
                  <p className="text-[13px] text-vanta-700 leading-relaxed font-[family-name:var(--font-inter)]">
                    {hero.role}
                  </p>
                </div>
              )}

              {/* Tags */}
              <div className="flex flex-wrap gap-2 mb-6">
                {hero.tags.map((tag) => (
                  <span key={tag} className="text-[11px] px-3 py-1 rounded-full bg-sky-500/8 text-vanta-600 font-medium border border-sky-500/15 font-[family-name:var(--font-inter)]">
                    {tag}
                  </span>
                ))}
              </div>

              {/* CTAs */}
              <div className="flex items-center gap-3 flex-wrap">
                <button
                  onClick={() => heroRouter.push(`/work/${hero.id}`)}
                  className="inline-flex items-center gap-2 w-fit text-sm font-medium text-vanta-700 border border-vanta-200 rounded-full px-5 py-2 hover:border-vanta-400 hover:text-vanta-950 transition-all duration-300 font-[family-name:var(--font-inter)] group/cta"
                >
                  View Case Study
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" className="transition-transform duration-300 group-hover/cta:translate-x-1">
                    <path d="M3 8h10m0 0L9 4m4 4L9 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {hero.liveUrl && (
                  <a
                    href={hero.liveUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1.5 w-fit text-sm font-medium text-white bg-vanta-950 rounded-full px-5 py-2 hover:bg-vanta-800 transition-all duration-300 font-[family-name:var(--font-inter)]"
                  >
                    {hero.liveLabel || "Live"}
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                      <path d="M6 3h7v7M13 3L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </a>
                )}
              </div>
            </div>

            {/* Mockup — right (auto-scrolling) */}
            <div className="lg:col-span-7 relative overflow-hidden min-h-[300px] md:min-h-[400px]" style={{ perspective: "1000px" }}>
              <motion.div
                className="h-full"
                style={{ transformStyle: "preserve-3d" }}
                initial={{ rotateY: -4, rotateX: 2, scale: 0.98 }}
                whileHover={{ rotateY: 0, rotateX: 0, scale: 1.02 }}
                transition={{ duration: 0.6, ease: EASE_PRIMARY }}
              >
                {getMockup(hero.id, true, true)}
              </motion.div>
            </div>
          </motion.div>
        </FadeIn>

        {/* ── Bento Grid ─────────────────────────────────── */}
        <BentoGrid
          studies={bentoStudies}
          isHighlighted={isHighlighted}
          onHoverChange={setCursorVisible}
        />

        {/* ── Real Results — Vertical Metric Cards ─────── */}
        <FadeIn delay={0.2}>
          <div className="mt-14 text-center">
            <h3 className="text-2xl md:text-3xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-8">
              Real Results
            </h3>
            <div className="flex flex-wrap items-stretch justify-center gap-0">
              {TRUST_METRICS.map((m, i) => (
                <div key={m.label} className="flex items-center gap-0">
                  <TrustMetricCard metric={m} delay={0.1 * (i + 1)} />
                  {i < TRUST_METRICS.length - 1 && (
                    <div className="w-px h-12 bg-vanta-200/50" />
                  )}
                </div>
              ))}
            </div>
          </div>
        </FadeIn>
      </Container>
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════
   INLINE TRUST METRIC (for section intro)
   ═══════════════════════════════════════════════════════════════ */

function TrustMetricInline({ metric }: { metric: typeof TRUST_METRICS[number] }) {
  const ref = useRef<HTMLDivElement>(null);
  const isInView = useInView(ref, { once: true, amount: 0.5 });
  const count = useCounter(metric.value, isInView);

  return (
    <div ref={ref} className="flex items-center gap-1.5">
      <span className="text-sm font-bold text-vanta-950 font-[family-name:var(--font-sansita)]">
        {count}{metric.suffix}
      </span>
      <span className="text-xs text-vanta-500 font-[family-name:var(--font-inter)]">
        {metric.label}
      </span>
    </div>
  );
}
