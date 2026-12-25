"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "@/lib/utils";
import { navLinks } from "@/lib/data";
import { Button } from "@/components/ui/Button";
import { MobileMenu } from "./MobileMenu";

// Map section indices to nav href anchors (must match sectionMap in FullpageScroll)
const sectionIndexToHref: Record<number, string> = {
  1: "#services",
  2: "#work",
  3: "#process",
  4: "#collaborators",
  6: "#about",
};

export function Navbar({ delayEntrance = false }: { delayEntrance?: boolean }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const [activeHref, setActiveHref] = useState<string | null>(null);

  // Watch the data-section attribute set by FullpageScroll
  useEffect(() => {
    function checkSection() {
      const section = Number(document.documentElement.getAttribute("data-section"));
      setIsDark(section >= 2);
      setActiveHref(sectionIndexToHref[section] ?? null);
    }

    checkSection();
    const observer = new MutationObserver(checkSection);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-section"],
    });
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <motion.nav
        initial={{ y: -20, opacity: 0 }}
        animate={delayEntrance ? { y: -20, opacity: 0 } : { y: 0, opacity: 1 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        className={cn(
          "fixed top-0 left-0 right-0 z-50 transition-colors duration-300 backdrop-blur-md",
          mobileOpen && "!backdrop-blur-none"
        )}
        style={{
          background: mobileOpen
            ? "white"
            : "linear-gradient(to bottom, rgba(0,0,0,0.15) 0%, transparent 100%)",
        }}
      >
        <div className="mx-auto max-w-7xl px-6 md:px-8 lg:px-12">
          <div className="flex h-18 items-center justify-between">
            {/* Logo — scrolls to hero instead of page reload */}
            <a
              href="#hero"
              className={cn(
                "text-xl font-[family-name:var(--font-sansita)] tracking-tight transition-colors duration-700",
                mobileOpen ? "text-vanta-950" : isDark ? "text-white" : "text-vanta-950"
              )}
            >
              Vanta Studio
            </a>

            {/* Desktop nav */}
            <div className="hidden md:flex items-center gap-8">
              {navLinks.map((link) => {
                const isActive = activeHref === link.href;
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={cn(
                      "text-sm font-medium transition-colors duration-500 font-[family-name:var(--font-inter)] relative",
                      isActive
                        ? isDark ? "text-white" : "text-vanta-950"
                        : isDark
                          ? "text-white/60 hover:text-white"
                          : "text-vanta-500 hover:text-vanta-950"
                    )}
                  >
                    {link.label}
                    {isActive && (
                      <motion.span
                        layoutId="nav-underline"
                        className={cn(
                          "absolute -bottom-1 left-0 right-0 h-0.5 rounded-full",
                          isDark ? "bg-white" : "bg-vanta-950"
                        )}
                        transition={{ type: "spring", stiffness: 300, damping: 30 }}
                      />
                    )}
                  </Link>
                );
              })}
            </div>

            {/* Desktop CTA */}
            <div className="hidden md:block">
              <Button
                href="#contact"
                size="sm"
                className={cn(
                  "!shadow-lg transition-colors duration-700",
                  isDark
                    ? "!bg-white !text-vanta-950"
                    : "!bg-vanta-950 !text-white"
                )}
              >
                Start a Project
              </Button>
            </div>

            {/* Mobile hamburger */}
            <button
              onClick={() => setMobileOpen(!mobileOpen)}
              className="md:hidden relative w-8 h-8 flex items-center justify-center"
              aria-label={mobileOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileOpen}
            >
              <div className="flex flex-col gap-1.5">
                <span
                  className={cn(
                    "block h-0.5 w-6 transition-all duration-300 origin-center",
                    mobileOpen ? "bg-vanta-950" : isDark ? "bg-white" : "bg-white",
                    mobileOpen && "rotate-45 translate-y-[4px]"
                  )}
                />
                <span
                  className={cn(
                    "block h-0.5 w-6 transition-all duration-300 origin-center",
                    mobileOpen ? "bg-vanta-950" : isDark ? "bg-white" : "bg-white",
                    mobileOpen && "-rotate-45 -translate-y-[4px]"
                  )}
                />
              </div>
            </button>
          </div>
        </div>
      </motion.nav>

      <AnimatePresence>
        {mobileOpen && <MobileMenu onClose={() => setMobileOpen(false)} />}
      </AnimatePresence>
    </>
  );
}
