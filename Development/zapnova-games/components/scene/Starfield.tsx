"use client";

import { useEffect, useRef } from "react";
import { useReducedMotion } from "@/lib/hooks";

interface Star {
  x: number;
  y: number;
  z: number; // depth 0..1
  r: number;
  tw: number; // twinkle phase
}

/**
 * Canvas starfield. DPR-capped, pauses when offscreen or the tab is hidden,
 * and draws a single static frame under prefers-reduced-motion.
 */
export function Starfield({
  className = "",
  density = 1,
  parallax = true,
}: {
  className?: string;
  density?: number;
  parallax?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    let w = 0;
    let h = 0;
    let stars: Star[] = [];
    let raf = 0;
    let running = false;
    let mx = 0;
    let my = 0;

    const init = () => {
      const count = Math.round(((w * h) / 9000) * density);
      stars = Array.from({ length: count }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        z: Math.random(),
        r: Math.random() * 1.2 + 0.2,
        tw: Math.random() * Math.PI * 2,
      }));
    };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      for (const s of stars) {
        const twinkle = 0.5 + 0.5 * Math.sin(t * 0.001 + s.tw);
        const px = s.x + mx * s.z * 20;
        const py = s.y + my * s.z * 20;
        ctx.globalAlpha = (0.2 + 0.8 * twinkle) * (0.35 + 0.65 * s.z);
        ctx.beginPath();
        ctx.arc(px, py, s.r * (0.6 + s.z), 0, Math.PI * 2);
        ctx.fillStyle = s.z > 0.86 ? "#27e8ff" : "#ffffff";
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (running) raf = requestAnimationFrame(draw);
    };

    const start = () => {
      if (running || reduced) return;
      running = true;
      raf = requestAnimationFrame(draw);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    const resize = () => {
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, w * dpr);
      canvas.height = Math.max(1, h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      init();
      draw(0); // static frame so it never flashes empty
    };

    const onMove = (e: PointerEvent) => {
      mx = (e.clientX / window.innerWidth - 0.5) * 2;
      my = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    resize();
    window.addEventListener("resize", resize);
    if (parallax) window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);

    const io = new IntersectionObserver(([entry]) =>
      entry.isIntersecting ? start() : stop(),
    );
    io.observe(canvas);

    return () => {
      stop();
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVisibility);
      io.disconnect();
    };
  }, [reduced, density, parallax]);

  return <canvas ref={ref} className={`h-full w-full ${className}`} aria-hidden />;
}
