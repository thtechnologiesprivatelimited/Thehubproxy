"use client";

import { useState, useRef, useCallback, useEffect, Children } from "react";
import { motion } from "motion/react";
import { SectionProvider } from "./SectionContext";

// Map section IDs to indices (order must match children in page.tsx)
const sectionMap: Record<string, number> = {
  hero: 0,
  services: 1,
  work: 2,
  process: 3,
  collaborators: 4,
  testimonials: 5,
  about: 6,
  contact: 7,
  footer: 8,
};

// Day-to-night sky colors per section — rich, cinematic palette
const skyColors = [
  "#87CEEB", // 0: morning blue
  "#6BAED6", // 1: clear sky blue
  "#7EB8D9", // 2: soft afternoon blue (Work section — stays cool)
  "#D4A574", // 3: golden hour
  "#A05575", // 4: rose dusk
  "#6B4D8A", // 5: purple twilight
  "#2D2A5E", // 6: indigo dusk
  "#151540", // 7: deep night
  "#0A0A20", // 8: midnight
];

// Sun position & appearance per section (left side, descending)
const sunStates = [
  { top: "10%", left: "8%", scale: 1, opacity: 1, color: "from-yellow-200 via-yellow-300/90 to-orange-200/70", glow: "rgba(253,224,71,0.3)" },
  { top: "15%", left: "10%", scale: 0.95, opacity: 1, color: "from-yellow-200 via-yellow-300/90 to-orange-200/70", glow: "rgba(253,224,71,0.25)" },
  { top: "18%", left: "15%", scale: 0.85, opacity: 0.7, color: "from-yellow-200 via-yellow-300/80 to-amber-200/60", glow: "rgba(135,206,235,0.15)" },
  { top: "40%", left: "10%", scale: 0.85, opacity: 0.95, color: "from-orange-300 via-orange-400/90 to-red-300/70", glow: "rgba(251,146,60,0.35)" },
  { top: "60%", left: "8%", scale: 0.8, opacity: 0.8, color: "from-orange-400 via-red-400/90 to-red-500/70", glow: "rgba(248,113,113,0.3)" },
  { top: "82%", left: "6%", scale: 0.7, opacity: 0.4, color: "from-red-400 via-red-500/90 to-red-600/70", glow: "rgba(239,68,68,0.2)" },
  { top: "95%", left: "5%", scale: 0.5, opacity: 0, color: "from-red-500 via-red-600/90 to-red-700/70", glow: "rgba(0,0,0,0)" },
  { top: "100%", left: "5%", scale: 0.3, opacity: 0, color: "from-red-500 via-red-600/90 to-red-700/70", glow: "rgba(0,0,0,0)" },
  { top: "100%", left: "5%", scale: 0.3, opacity: 0, color: "from-red-500 via-red-600/90 to-red-700/70", glow: "rgba(0,0,0,0)" },
];

// Generate fixed star positions (seeded so they don't change between renders)
const stars = Array.from({ length: 60 }, (_, i) => ({
  left: `${(i * 17.3 + 5) % 100}%`,
  top: `${(i * 23.7 + 3) % 100}%`,
  size: 1 + (i % 3),
  delay: `${(i * 0.7) % 4}s`,
  duration: `${2 + (i % 3)}s`,
}));

const sectionVariants = {
  active: { y: "0%", opacity: 1 },
  above: { y: "-20%", opacity: 0 },
  below: { y: "100%", opacity: 1 },
};

const sectionTransition = {
  type: "tween" as const,
  duration: 1,
  ease: [0.25, 0.8, 0.25, 1] as [number, number, number, number],
};

interface FullpageScrollProps {
  children: React.ReactNode;
}

export function FullpageScroll({ children }: FullpageScrollProps) {
  const [current, setCurrent] = useState(0);
  const isAnimating = useRef(false);
  const touchStart = useRef(0);
  const sectionRefs = useRef<(HTMLDivElement | null)[]>([]);
  const sections = Children.toArray(children);
  const total = sections.length;

  // Helpers: check if section is scrolled to edge
  function isAtBottom(el: HTMLElement): boolean {
    return el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
  }
  function isAtTop(el: HTMLElement): boolean {
    return el.scrollTop <= 2;
  }
  function hasOverflow(el: HTMLElement): boolean {
    return el.scrollHeight > el.clientHeight + 2;
  }

  const goTo = useCallback(
    (index: number) => {
      if (isAnimating.current || index < 0 || index >= total || index === current)
        return;
      isAnimating.current = true;
      // Reset scroll position of the target section
      const targetEl = sectionRefs.current[index];
      if (targetEl) targetEl.scrollTop = 0;
      setCurrent(index);
      // Lock is released via onAnimationComplete on the active section
    },
    [current, total]
  );

  // Wheel handler — allows internal scrolling for tall sections
  useEffect(() => {
    function onWheel(e: WheelEvent) {
      if (isAnimating.current) {
        e.preventDefault();
        return;
      }

      const sectionEl = sectionRefs.current[current];
      const sectionHasOverflow = sectionEl && hasOverflow(sectionEl);

      if (sectionHasOverflow && sectionEl) {
        // Section has scrollable content — check edges
        if (e.deltaY > 30 && isAtBottom(sectionEl)) {
          e.preventDefault();
          goTo(current + 1);
        } else if (e.deltaY < -30 && isAtTop(sectionEl)) {
          e.preventDefault();
          goTo(current - 1);
        }
        // Otherwise: let the event propagate for internal scrolling
      } else {
        // No overflow — navigate immediately
        e.preventDefault();
        if (e.deltaY > 30) goTo(current + 1);
        else if (e.deltaY < -30) goTo(current - 1);
      }
    }
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, [current, goTo]);

  // Touch handler — allows internal scrolling for tall sections
  useEffect(() => {
    function onTouchStart(e: TouchEvent) {
      touchStart.current = e.touches[0].clientY;
    }
    function onTouchEnd(e: TouchEvent) {
      if (isAnimating.current) return;
      const diff = touchStart.current - e.changedTouches[0].clientY;

      const sectionEl = sectionRefs.current[current];
      const sectionHasOverflow = sectionEl && hasOverflow(sectionEl);

      if (sectionHasOverflow && sectionEl) {
        if (diff > 50 && isAtBottom(sectionEl)) {
          goTo(current + 1);
        } else if (diff < -50 && isAtTop(sectionEl)) {
          goTo(current - 1);
        }
      } else {
        if (diff > 50) goTo(current + 1);
        else if (diff < -50) goTo(current - 1);
      }
    }
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchend", onTouchEnd);
    };
  }, [current, goTo]);

  // Keyboard
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "ArrowDown") goTo(current + 1);
      else if (e.key === "ArrowUp") goTo(current - 1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, goTo]);

  // Custom event navigation
  useEffect(() => {
    function onNavigate(e: Event) {
      goTo((e as CustomEvent<number>).detail);
    }
    window.addEventListener("fullpage-navigate", onNavigate);
    return () => window.removeEventListener("fullpage-navigate", onNavigate);
  }, [goTo]);

  // Anchor link interception
  useEffect(() => {
    function onClick(e: MouseEvent) {
      const target = (e.target as HTMLElement).closest("a");
      if (!target) return;
      const href = target.getAttribute("href");
      if (!href || !href.startsWith("#")) return;
      const id = href.slice(1);
      const index = sectionMap[id];
      if (index !== undefined) {
        e.preventDefault();
        goTo(index);
      }
    }
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [goTo]);

  // Navigate to hash section on mount (e.g. /#work from a Link)
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash && sectionMap[hash] !== undefined) {
      // Small delay so the component is fully mounted
      setTimeout(() => goTo(sectionMap[hash]), 100);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Set CSS variable for navbar to detect dark mode
  useEffect(() => {
    document.documentElement.setAttribute("data-section", String(current));
  }, [current]);

  function getState(index: number): "active" | "above" | "below" {
    if (index === current) return "active";
    if (index < current) return "above";
    return "below";
  }

  const sun = sunStates[current] || sunStates[sunStates.length - 1];
  const starsVisible = current >= 4;
  const isDark = current >= 5;

  return (
    <div className="fixed inset-0 overflow-hidden">
      {/* Sky background */}
      <motion.div
        className="fixed inset-0 z-0"
        animate={{ backgroundColor: skyColors[current] || skyColors[skyColors.length - 1] }}
        transition={{ duration: 1, ease: "easeInOut" }}
      />

      {/* Stars layer */}
      <div
        className="fixed inset-0 z-[1] pointer-events-none transition-opacity duration-1000"
        style={{ opacity: starsVisible ? 1 : 0 }}
      >
        {stars.map((star, i) => (
          <div
            key={i}
            className="absolute rounded-full bg-white animate-twinkle"
            style={{
              left: star.left,
              top: star.top,
              width: star.size,
              height: star.size,
              animationDelay: star.delay,
              animationDuration: star.duration,
            }}
          />
        ))}
      </div>

      {/* Sun */}
      <motion.div
        className="fixed z-[2] pointer-events-none"
        animate={{
          top: sun.top,
          left: sun.left,
          scale: sun.scale,
          opacity: sun.opacity,
        }}
        transition={{ duration: 1, ease: "easeInOut" }}
      >
        {/* Outer glow */}
        <div
          className="absolute -inset-16 rounded-full blur-[60px] transition-colors duration-700"
          style={{ backgroundColor: sun.glow, willChange: "transform" }}
        />
        {/* Mid glow */}
        <div
          className="absolute -inset-8 rounded-full blur-[30px] transition-colors duration-700"
          style={{ backgroundColor: sun.glow, willChange: "transform" }}
        />
        {/* Sun body */}
        <div className={`w-28 h-28 md:w-36 md:h-36 rounded-full bg-gradient-to-br ${sun.color} transition-all duration-1000`} />
        {/* Inner highlight */}
        <div className="absolute top-3 left-4 w-12 h-12 md:w-16 md:h-16 rounded-full bg-white/30 blur-[6px]" />
      </motion.div>

      {/* Moon (appears in night sections) */}
      <motion.div
        className="fixed z-[2] pointer-events-none"
        animate={{
          opacity: isDark ? 0.9 : 0,
          top: isDark ? "12%" : "5%",
          right: "10%",
        }}
        transition={{ duration: 1, ease: "easeInOut" }}
      >
        <div className="w-16 h-16 md:w-20 md:h-20 rounded-full bg-gradient-to-br from-gray-100 via-gray-200 to-gray-300 shadow-[0_0_40px_10px_rgba(200,200,255,0.15)]" />
        {/* Craters */}
        <div className="absolute top-3 left-4 w-4 h-4 rounded-full bg-gray-300/40" />
        <div className="absolute top-8 right-3 w-3 h-3 rounded-full bg-gray-300/30" />
        <div className="absolute bottom-4 left-6 w-2 h-2 rounded-full bg-gray-300/25" />
      </motion.div>

      {/* Section navigation dots */}
      <div className="fixed right-3 md:right-6 top-1/2 -translate-y-1/2 z-50 flex flex-col gap-1.5 md:gap-2">
        {sections.map((_, i) => (
          <button
            key={i}
            onClick={() => goTo(i)}
            className={`w-1.5 md:w-2 h-1.5 md:h-2 rounded-full transition-all duration-500 ${
              i === current
                ? isDark
                  ? "bg-white !h-3.5 md:!h-5"
                  : "bg-vanta-950 !h-3.5 md:!h-5"
                : isDark
                  ? "bg-white/30 hover:bg-white/60"
                  : "bg-vanta-950/20 hover:bg-vanta-950/40"
            }`}
            aria-label={`Go to section ${i + 1}`}
          />
        ))}
      </div>

      {/* Sections */}
      {sections.map((child, i) => {
        const isNearby = Math.abs(i - current) <= 1;
        return (
          <motion.div
            key={i}
            ref={(el) => { sectionRefs.current[i] = el; }}
            initial={i === 0 ? "active" : "below"}
            animate={getState(i)}
            variants={sectionVariants}
            transition={sectionTransition}
            onAnimationComplete={() => {
              if (i === current) isAnimating.current = false;
            }}
            className={`fixed inset-0 overflow-y-auto z-[3] ${isNearby ? "will-change-transform" : ""}`}
            style={{ zIndex: i === current ? 10 : i < current ? 5 : 1 }}
          >
            <SectionProvider active={i === current}>
              {child}
            </SectionProvider>
          </motion.div>
        );
      })}
    </div>
  );
}
