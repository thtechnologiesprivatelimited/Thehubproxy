"use client";

import { useState, useCallback, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { IntroAnimation } from "@/components/animations/IntroAnimation";
import { Navbar } from "@/components/layout/Navbar";
import { HeroSection } from "@/components/sections/HeroSection";
import { ServicesSection } from "@/components/sections/ServicesSection";
import { CaseStudiesSection } from "@/components/sections/CaseStudiesSection";
import { ProcessSection } from "@/components/sections/ProcessSection";
import { CollaboratorsSection } from "@/components/sections/CollaboratorsSection";
import { TestimonialsSection } from "@/components/sections/TestimonialsSection";
import { AboutStudioSection } from "@/components/sections/AboutStudioSection";
import { CTASection } from "@/components/sections/CTASection";
import { Footer } from "@/components/layout/Footer";
import { FullpageScroll } from "@/components/animations/FullpageScroll";

export default function HomePage() {
  const [entered, setEntered] = useState(false);
  const [showIntro, setShowIntro] = useState(true);
  const [introDone, setIntroDone] = useState(false);

  // Enable fullpage scroll lock on homepage
  useEffect(() => {
    document.documentElement.classList.add("fullpage-scroll");
    return () => document.documentElement.classList.remove("fullpage-scroll");
  }, []);

  // Skip intro if already seen this session (return visit / back navigation)
  useEffect(() => {
    try {
      if (sessionStorage.getItem("vanta-intro-seen") === "1") {
        setEntered(true);
        setShowIntro(false);
        setIntroDone(true);
      }
    } catch {}
  }, []);

  // Mark intro as seen once it completes
  useEffect(() => {
    if (introDone) {
      try { sessionStorage.setItem("vanta-intro-seen", "1"); } catch {}
    }
  }, [introDone]);

  // Skip intro + gate for reduced-motion preference
  useEffect(() => {
    try {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setEntered(true);
        setShowIntro(false);
        setIntroDone(true);
      }
    } catch {}
  }, []);

  const handleIntroComplete = useCallback(() => {
    setShowIntro(false);
  }, []);

  // Gate screen — click unlocks AudioContext, then starts intro
  if (!entered) {
    return (
      <motion.div
        className="fixed inset-0 z-[70] flex flex-col items-center justify-center cursor-pointer"
        style={{ background: "linear-gradient(180deg, #0A0A20 0%, #151540 100%)" }}
        onClick={() => setEntered(true)}
        initial={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.3 }}
      >
        <motion.p
          className="text-3xl md:text-5xl font-bold font-[family-name:var(--font-sansita)] text-white/90"
          animate={{ opacity: [0.5, 1, 0.5] }}
          transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
        >
          Vanta Studio
        </motion.p>
        <motion.p
          className="mt-4 text-sm text-white/40 font-[family-name:var(--font-inter)] tracking-widest uppercase"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.5, duration: 0.6 }}
        >
          Click anywhere to enter
        </motion.p>
      </motion.div>
    );
  }

  return (
    <>
      <AnimatePresence onExitComplete={() => setIntroDone(true)}>
        {showIntro && (
          <IntroAnimation key="intro" onComplete={handleIntroComplete} />
        )}
      </AnimatePresence>
      <Navbar delayEntrance={showIntro && !introDone} />
      <FullpageScroll>
        <HeroSection />
        <ServicesSection />
        <CaseStudiesSection />
        <ProcessSection />
        <CollaboratorsSection />
        <TestimonialsSection />
        <AboutStudioSection />
        <CTASection />
        <Footer />
      </FullpageScroll>
    </>
  );
}
