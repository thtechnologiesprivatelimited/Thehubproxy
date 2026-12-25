"use client";

import { useEffect, useState, useRef } from "react";
import { motion } from "motion/react";
import { EXPO_OUT } from "@/lib/animations";

/* ── Ambient intro soundscape (Web Audio API) ── */
function playIntroSound() {
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.18, ctx.currentTime);
  master.connect(ctx.destination);

  // — Deep ambient drone (night) —
  const drone = ctx.createOscillator();
  drone.type = "sine";
  drone.frequency.setValueAtTime(80, ctx.currentTime);
  drone.frequency.linearRampToValueAtTime(120, ctx.currentTime + 3);
  drone.frequency.linearRampToValueAtTime(200, ctx.currentTime + 5);
  const droneGain = ctx.createGain();
  droneGain.gain.setValueAtTime(0, ctx.currentTime);
  droneGain.gain.linearRampToValueAtTime(0.5, ctx.currentTime + 0.8);
  droneGain.gain.linearRampToValueAtTime(0.3, ctx.currentTime + 3);
  droneGain.gain.linearRampToValueAtTime(0, ctx.currentTime + 5.8);
  const droneFilter = ctx.createBiquadFilter();
  droneFilter.type = "lowpass";
  droneFilter.frequency.setValueAtTime(200, ctx.currentTime);
  droneFilter.frequency.linearRampToValueAtTime(600, ctx.currentTime + 3.5);
  drone.connect(droneFilter).connect(droneGain).connect(master);
  drone.start(ctx.currentTime);
  drone.stop(ctx.currentTime + 6);

  // — Shimmer pad (dawn → morning rise) —
  const shimmer = ctx.createOscillator();
  shimmer.type = "triangle";
  shimmer.frequency.setValueAtTime(220, ctx.currentTime + 1.5);
  shimmer.frequency.linearRampToValueAtTime(440, ctx.currentTime + 4);
  const shimmerGain = ctx.createGain();
  shimmerGain.gain.setValueAtTime(0, ctx.currentTime);
  shimmerGain.gain.linearRampToValueAtTime(0, ctx.currentTime + 1.4);
  shimmerGain.gain.linearRampToValueAtTime(0.25, ctx.currentTime + 2.5);
  shimmerGain.gain.linearRampToValueAtTime(0.35, ctx.currentTime + 3.5);
  shimmerGain.gain.linearRampToValueAtTime(0, ctx.currentTime + 5.6);
  const shimmerFilter = ctx.createBiquadFilter();
  shimmerFilter.type = "bandpass";
  shimmerFilter.frequency.setValueAtTime(400, ctx.currentTime);
  shimmerFilter.frequency.linearRampToValueAtTime(1200, ctx.currentTime + 4);
  shimmerFilter.Q.value = 2;
  shimmer.connect(shimmerFilter).connect(shimmerGain).connect(master);
  shimmer.start(ctx.currentTime + 1.5);
  shimmer.stop(ctx.currentTime + 6);

  // — Bright chime when brand text appears —
  const chime = ctx.createOscillator();
  chime.type = "sine";
  chime.frequency.setValueAtTime(880, ctx.currentTime + 3.5);
  const chimeGain = ctx.createGain();
  chimeGain.gain.setValueAtTime(0, ctx.currentTime);
  chimeGain.gain.linearRampToValueAtTime(0, ctx.currentTime + 3.49);
  chimeGain.gain.linearRampToValueAtTime(0.3, ctx.currentTime + 3.55);
  chimeGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 5.5);
  chime.connect(chimeGain).connect(master);
  chime.start(ctx.currentTime + 3.5);
  chime.stop(ctx.currentTime + 5.5);

  // — Second harmonic chime —
  const chime2 = ctx.createOscillator();
  chime2.type = "sine";
  chime2.frequency.setValueAtTime(1320, ctx.currentTime + 3.7);
  const chime2Gain = ctx.createGain();
  chime2Gain.gain.setValueAtTime(0, ctx.currentTime);
  chime2Gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 3.69);
  chime2Gain.gain.linearRampToValueAtTime(0.15, ctx.currentTime + 3.75);
  chime2Gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 5.2);
  chime2.connect(chime2Gain).connect(master);
  chime2.start(ctx.currentTime + 3.7);
  chime2.stop(ctx.currentTime + 5.2);

  // — Master fade-out —
  master.gain.linearRampToValueAtTime(0, ctx.currentTime + 5.8);

  // Cleanup — guard against double-close
  const closeCtx = () => {
    if (ctx.state !== "closed") ctx.close();
  };
  setTimeout(closeCtx, 6500);

  return closeCtx;
}

interface IntroAnimationProps {
  onComplete: () => void;
}

export function IntroAnimation({ onComplete }: IntroAnimationProps) {
  const [phase, setPhase] = useState(0);
  const soundCleanup = useRef<(() => void) | null>(null);
  // phase 0: night sky + stars + comets
  // phase 1: dawn (twilight + horizon glow + sun peeks)
  // phase 2: morning (blue sky, sun risen, brand text)
  // phase 3: exit

  useEffect(() => {
    // Play intro sound (user interaction may be needed for AudioContext)
    try {
      soundCleanup.current = playIntroSound();
    } catch {
      // AudioContext may not be available (e.g. missing user gesture, unsupported browser)
      // Gracefully skip audio — the visual animation continues without it
    }

    const timers = [
      setTimeout(() => setPhase(1), 1500),   // night → dawn at 1.5s
      setTimeout(() => setPhase(2), 3200),   // dawn → morning at 3.2s (longer dawn for smoothness)
      setTimeout(() => setPhase(3), 5400),   // begin exit at 5.4s
      setTimeout(onComplete, 5800),          // unmount at 5.8s
    ];
    return () => {
      timers.forEach(clearTimeout);
      soundCleanup.current?.();
    };
  }, [onComplete]);

  // Sky colors — added intermediate dawn step for smoother gradient
  const skyTop = ["#0A0A20", "#1E1B4B", "#87CEEB", "#87CEEB"][phase];
  const skyBottom = ["#151540", "#7C3A5E", "#c8e6ff", "#c8e6ff"][phase];

  return (
    <motion.div
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center overflow-hidden"
      exit={{ scale: 1.12, opacity: 0 }}
      transition={{ duration: 0.7, ease: EXPO_OUT }}
    >
      {/* ── Sky ── */}
      <div
        className="absolute inset-0"
        style={{
          background: `linear-gradient(180deg, ${skyTop} 0%, ${skyBottom} 100%)`,
          transition: "background 2.2s ease-in-out",
        }}
      />

      {/* ── Stars ── */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          opacity: phase === 0 ? 1 : phase === 1 ? 0.4 : 0,
          transition: "opacity 2.5s ease-out",
        }}
      >
        {[
          { x: "12%", y: "10%", s: 3.5 }, { x: "28%", y: "7%", s: 2.5 },
          { x: "52%", y: "14%", s: 4 },   { x: "70%", y: "9%", s: 3 },
          { x: "88%", y: "16%", s: 3 },   { x: "18%", y: "28%", s: 2.5 },
          { x: "42%", y: "22%", s: 3 },   { x: "62%", y: "32%", s: 3.5 },
          { x: "92%", y: "25%", s: 2.5 }, { x: "8%", y: "42%", s: 3 },
          { x: "35%", y: "38%", s: 3 },   { x: "75%", y: "45%", s: 2.5 },
          { x: "48%", y: "52%", s: 3 },   { x: "22%", y: "58%", s: 2.5 },
          { x: "80%", y: "55%", s: 3.5 }, { x: "58%", y: "65%", s: 2.5 },
          { x: "5%", y: "20%", s: 2 },    { x: "95%", y: "38%", s: 2 },
          { x: "15%", y: "72%", s: 2.5 }, { x: "65%", y: "70%", s: 2 },
          { x: "38%", y: "8%", s: 3 },    { x: "82%", y: "68%", s: 2.5 },
          { x: "50%", y: "40%", s: 2 },   { x: "72%", y: "28%", s: 2 },
        ].map((star, i) => (
          <motion.div
            key={i}
            className="absolute rounded-full bg-white"
            style={{
              left: star.x,
              top: star.y,
              width: star.s,
              height: star.s,
              boxShadow: `0 0 ${star.s * 2}px ${star.s}px rgba(255,255,255,0.3)`,
            }}
            animate={{ opacity: [0.4, 1, 0.4], scale: [1, 1.5, 1] }}
            transition={{
              duration: 1.5 + (i % 4) * 0.4,
              repeat: Infinity,
              ease: "easeInOut",
              delay: i * 0.06,
            }}
          />
        ))}
      </div>

      {/* ── Shooting comets ── */}
      <div
        className="absolute inset-0 pointer-events-none overflow-hidden"
        style={{
          opacity: phase <= 1 ? 1 : 0,
          transition: "opacity 1.5s ease-out",
        }}
      >
        {[
          { startX: "-5%", startY: "5%", delay: 0.2, dur: 1.2, travelX: 600, travelY: 350, angle: 30 },
          { startX: "30%", startY: "2%", delay: 0.9, dur: 1.0, travelX: 500, travelY: 300, angle: 33 },
        ].map((comet, i) => (
          <motion.div
            key={`comet-${i}`}
            className="absolute"
            style={{
              left: comet.startX,
              top: comet.startY,
              rotate: `${comet.angle}deg`,
            }}
            initial={{ x: 0, y: 0, opacity: 0 }}
            animate={{
              x: [0, comet.travelX],
              y: [0, comet.travelY],
              opacity: [0, 1, 1, 0],
            }}
            transition={{
              duration: comet.dur,
              delay: comet.delay,
              ease: "easeOut",
              times: [0, 0.05, 0.6, 1],
            }}
          >
            {/* Comet head — bright core */}
            <div
              className="w-5 h-5 rounded-full bg-white relative"
              style={{ boxShadow: "0 0 20px 8px rgba(255,255,255,0.8), 0 0 50px 20px rgba(180,210,255,0.5), 0 0 80px 30px rgba(150,190,255,0.2)" }}
            />
            {/* Comet tail — wide gradient streak */}
            <div
              className="absolute top-1/2 right-full -translate-y-1/2"
              style={{
                width: 200,
                height: 6,
                background: "linear-gradient(to left, rgba(255,255,255,0.9), rgba(180,210,255,0.4), rgba(150,180,255,0.1), transparent)",
                borderRadius: 3,
                filter: "blur(1px)",
              }}
            />
            {/* Outer glow tail */}
            <div
              className="absolute top-1/2 right-full -translate-y-1/2"
              style={{
                width: 300,
                height: 16,
                background: "linear-gradient(to left, rgba(200,220,255,0.4), rgba(150,180,255,0.1), transparent)",
                borderRadius: 8,
                filter: "blur(4px)",
              }}
            />
          </motion.div>
        ))}
      </div>

      {/* ── Horizon glow — warm band during dawn ── */}
      <div
        className="absolute bottom-0 left-0 right-0 h-[45%] pointer-events-none"
        style={{
          background: "linear-gradient(0deg, rgba(212,165,116,0.6) 0%, rgba(180,100,120,0.25) 40%, transparent 100%)",
          opacity: phase === 1 ? 1 : phase === 2 ? 0.3 : 0,
          transition: "opacity 2s ease-in-out",
        }}
      />

      {/* ── Sun orb ── */}
      <motion.div
        className="absolute pointer-events-none"
        style={{ left: "50%", marginLeft: "-56px" }}
        initial={{ top: "105%", scale: 0.2, opacity: 0 }}
        animate={{
          top: phase >= 2 ? "22%" : phase >= 1 ? "55%" : "105%",
          scale: phase >= 2 ? 1 : phase >= 1 ? 0.5 : 0.2,
          opacity: phase >= 1 ? 1 : 0,
        }}
        transition={{ duration: 2.4, ease: EXPO_OUT }}
      >
        {/* Outer glow */}
        <div
          className="absolute -inset-28 rounded-full blur-[90px]"
          style={{
            backgroundColor: phase >= 2 ? "rgba(253,224,71,0.35)" : "rgba(253,180,71,0.25)",
            opacity: phase >= 1 ? 1 : 0,
            transition: "all 2s ease-out",
          }}
        />
        {/* Mid glow */}
        <div
          className="absolute -inset-14 rounded-full blur-[50px]"
          style={{
            backgroundColor: phase >= 2 ? "rgba(253,224,71,0.3)" : "rgba(253,200,71,0.2)",
            opacity: phase >= 1 ? 1 : 0,
            transition: "all 1.6s ease-out 0.3s",
          }}
        />
        {/* Sun body */}
        <div className="w-28 h-28 rounded-full bg-gradient-to-br from-yellow-200 via-yellow-300/90 to-orange-200/70" />
        {/* Inner highlight */}
        <div className="absolute top-3 left-4 w-10 h-10 rounded-full bg-white/30 blur-[6px]" />
      </motion.div>

      {/* ── Brand text ── */}
      <motion.div
        className="relative z-10 flex flex-col items-center"
        initial="hidden"
        animate={phase >= 2 ? "visible" : "hidden"}
        variants={{
          hidden: {},
          visible: { transition: { staggerChildren: 0.18, delayChildren: 0.3 } },
        }}
      >
        <div className="flex gap-3 md:gap-5">
          {["Vanta", "Studio"].map((word, i) => (
            <span key={i} className="inline-block overflow-hidden">
              <motion.span
                className="inline-block text-5xl md:text-7xl lg:text-8xl font-bold font-[family-name:var(--font-sansita)]"
                variants={{
                  hidden: { y: "120%", opacity: 0 },
                  visible: {
                    y: "0%",
                    opacity: 1,
                    transition: { duration: 1, ease: EXPO_OUT },
                  },
                }}
                style={{
                  color: phase >= 2 ? "#121220" : "#ffffff",
                  transition: "color 1.4s ease-in-out",
                  textShadow: phase >= 2
                    ? "0 2px 30px rgba(135,206,235,0.3)"
                    : "0 2px 30px rgba(255,255,255,0.2)",
                }}
              >
                {word}
              </motion.span>
            </span>
          ))}
        </div>

        {/* Subtitle */}
        <motion.p
          variants={{
            hidden: { opacity: 0, y: 15 },
            visible: {
              opacity: 1,
              y: 0,
              transition: { duration: 0.8, delay: 0.7, ease: EXPO_OUT },
            },
          }}
          className="mt-4 md:mt-6 text-xs md:text-sm font-[family-name:var(--font-inter)] tracking-[0.3em] uppercase"
          style={{
            color: phase >= 2 ? "rgba(18,18,32,0.5)" : "rgba(255,255,255,0.4)",
            transition: "color 1.4s ease-in-out",
          }}
        >
          Digital Product Studio
        </motion.p>

        {/* Decorative line */}
        <motion.div
          variants={{
            hidden: { scaleX: 0, opacity: 0 },
            visible: {
              scaleX: 1,
              opacity: 1,
              transition: { duration: 1, delay: 1.1, ease: EXPO_OUT },
            },
          }}
          className="mt-5 w-16 h-px origin-center"
          style={{
            backgroundColor: phase >= 2 ? "rgba(18,18,32,0.2)" : "rgba(255,255,255,0.2)",
            transition: "background-color 1.4s ease-in-out",
          }}
        />
      </motion.div>

      {/* ── Rising golden particles ── */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        {[
          { x: "15%", delay: 0.4, size: 4, dur: 4 },
          { x: "32%", delay: 0.8, size: 3, dur: 3.5 },
          { x: "50%", delay: 0.2, size: 5, dur: 4.5 },
          { x: "68%", delay: 1.0, size: 3, dur: 3.6 },
          { x: "25%", delay: 1.2, size: 4, dur: 4.2 },
          { x: "80%", delay: 0.6, size: 3, dur: 3.4 },
          { x: "42%", delay: 1.1, size: 3, dur: 3.8 },
          { x: "58%", delay: 0.3, size: 4, dur: 4 },
          { x: "90%", delay: 0.9, size: 3, dur: 3.2 },
          { x: "8%", delay: 1.3, size: 3, dur: 3.6 },
        ].map((p, i) => (
          <motion.div
            key={i}
            className="absolute rounded-full"
            style={{
              left: p.x,
              bottom: "0%",
              width: p.size,
              height: p.size,
              backgroundColor: "rgba(253,224,71,0.35)",
            }}
            initial={{ y: 0, opacity: 0 }}
            animate={phase >= 2 ? { y: -600, opacity: [0, 0.5, 0.4, 0] } : {}}
            transition={{ duration: p.dur, delay: p.delay, ease: "easeOut" }}
          />
        ))}
      </div>
    </motion.div>
  );
}
