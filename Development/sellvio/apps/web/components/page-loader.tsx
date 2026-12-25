"use client";

import { useEffect, useState } from "react";

export function PageLoader() {
  const [phase, setPhase] = useState<"intro" | "reveal" | "fading" | "done">(
    "intro"
  );
  const [count, setCount] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setCount((prev) => {
        if (prev >= 100) {
          clearInterval(interval);
          return 100;
        }
        const increment = prev < 60 ? 4 : prev < 85 ? 2 : 1;
        return Math.min(prev + increment, 100);
      });
    }, 40);

    const revealTimer = setTimeout(() => setPhase("reveal"), 2200);
    const fadeTimer = setTimeout(() => setPhase("fading"), 2800);
    const doneTimer = setTimeout(() => setPhase("done"), 3500);

    return () => {
      clearInterval(interval);
      clearTimeout(revealTimer);
      clearTimeout(fadeTimer);
      clearTimeout(doneTimer);
    };
  }, []);

  if (phase === "done") return null;

  return (
    <div
      className="fixed inset-0 z-[9999] overflow-hidden transition-all duration-700"
      style={{
        opacity: phase === "fading" ? 0 : 1,
        pointerEvents: phase === "fading" ? "none" : "auto",
      }}
    >
      {/* Dark background */}
      <div className="absolute inset-0 bg-[#0a0a0a]" />

      {/* Animated gradient orbs */}
      <div
        className="absolute left-1/2 top-1/2 h-[600px] w-[600px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-20 blur-[120px] transition-transform duration-[2000ms]"
        style={{
          background:
            "radial-gradient(circle, rgba(79,70,229,0.6) 0%, transparent 70%)",
          transform:
            phase === "reveal"
              ? "translate(-50%, -50%) scale(3)"
              : "translate(-50%, -50%) scale(1)",
        }}
      />
      <div
        className="absolute left-[60%] top-[40%] h-[400px] w-[400px] rounded-full opacity-15 blur-[100px]"
        style={{
          background:
            "radial-gradient(circle, rgba(124,58,237,0.5) 0%, transparent 70%)",
        }}
      />

      {/* Centered content */}
      <div className="relative flex h-full flex-col items-center justify-center">
        <div
          className="flex flex-col items-center transition-all duration-700"
          style={{
            opacity: phase === "reveal" ? 0 : 1,
            transform: phase === "reveal" ? "scale(1.5)" : "scale(1)",
          }}
        >
          {/* Logo - centered */}
          <div className="animate-[loader-bounce_0.7s_cubic-bezier(0.34,1.56,0.64,1)_0.1s_both]">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-white/10 backdrop-blur-sm">
              <span className="text-3xl font-bold text-white">S</span>
            </div>
          </div>

          {/* Brand */}
          <h1 className="mt-5 animate-[loader-fade-up_0.5s_ease-out_0.5s_both] text-2xl font-bold tracking-[-0.02em] text-white">
            Sellvio
          </h1>

          {/* Tagline */}
          <p className="mt-2 animate-[loader-fade-up_0.5s_ease-out_0.7s_both] text-[11px] uppercase tracking-[0.25em] text-white/40">
            The smarter way to sell online
          </p>
        </div>

        {/* Progress at bottom */}
        <div
          className="absolute bottom-16 left-0 right-0 px-8 transition-opacity duration-500"
          style={{ opacity: phase === "reveal" ? 0 : 1 }}
        >
          <div className="mx-auto max-w-xs">
            <div className="mb-3 flex items-baseline justify-between">
              <span className="text-[10px] uppercase tracking-[0.2em] text-white/30">
                Loading
              </span>
              <span className="tabular-nums text-xs font-medium text-white/50">
                {count}%
              </span>
            </div>
            <div className="h-[1px] w-full bg-white/10">
              <div
                className="h-full bg-gradient-to-r from-indigo-500 to-purple-500 transition-all duration-100 ease-out"
                style={{ width: `${count}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* White flash reveal */}
      <div
        className="absolute inset-0 bg-white transition-opacity duration-700"
        style={{ opacity: phase === "reveal" || phase === "fading" ? 1 : 0 }}
      />
    </div>
  );
}
