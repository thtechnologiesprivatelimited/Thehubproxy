"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Lenis from "lenis";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useReducedMotion } from "@/lib/hooks";
import { useSite } from "./SiteProvider";

/**
 * Wires Lenis smooth scroll to a single GSAP ticker so ScrollTrigger and Lenis
 * share one rAF loop (no double-rAF jank). Disabled entirely under
 * prefers-reduced-motion, where native scroll takes over.
 */
export function SmoothScrollProvider({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const { introDone } = useSite();
  const lenisRef = useRef<Lenis | null>(null);

  useEffect(() => {
    if (reduced) return;

    gsap.registerPlugin(ScrollTrigger);

    const lenis = new Lenis({
      duration: 1.15,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      wheelMultiplier: 1,
      touchMultiplier: 1.5,
    });
    lenisRef.current = lenis;
    window.__lenis = lenis;

    lenis.on("scroll", ScrollTrigger.update);

    const raf = (time: number) => lenis.raf(time * 1000);
    gsap.ticker.add(raf);
    gsap.ticker.lagSmoothing(0);

    // Start stopped; the intro releases scroll when it finishes.
    lenis.stop();

    return () => {
      gsap.ticker.remove(raf);
      lenis.destroy();
      window.__lenis = null;
      lenisRef.current = null;
    };
  }, [reduced]);

  // Lock scrolling during the intro, release when it completes.
  useEffect(() => {
    if (reduced) {
      document.documentElement.style.overflow = introDone ? "" : "hidden";
      return;
    }
    const lenis = lenisRef.current;
    if (!lenis) return;
    if (introDone) lenis.start();
    else lenis.stop();
  }, [introDone, reduced]);

  // Refresh triggers once the DOM has settled after intro.
  useEffect(() => {
    if (reduced || !introDone) return;
    const id = window.setTimeout(() => ScrollTrigger.refresh(), 120);
    return () => window.clearTimeout(id);
  }, [introDone, reduced]);

  return <>{children}</>;
}
