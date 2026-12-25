"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Menu, X } from "lucide-react";
import { Logo } from "@/components/ui/Logo";
import { GlowButton } from "@/components/ui/GlowButton";
import { useSite } from "@/components/providers/SiteProvider";
import { openTrailer } from "@/components/ui/TrailerModal";
import { scrollToId } from "@/lib/scroll";
import { nav } from "@/lib/site";

export function Navbar() {
  const { introDone, play } = useSite();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const go = (href: string) => {
    play("click");
    setMenuOpen(false);
    if (href === "#watch-trailer") openTrailer();
    else scrollToId(href);
  };

  return (
    <>
      <motion.header
        initial={{ y: -80, opacity: 0 }}
        animate={introDone ? { y: 0, opacity: 1 } : { y: -80, opacity: 0 }}
        transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.2 }}
        className="fixed inset-x-0 top-0 z-[70] flex justify-center px-4"
      >
        <nav
          className={`mt-3 flex w-full max-w-7xl items-center justify-between rounded-full px-4 py-2.5 transition-all duration-500 md:px-6 ${
            scrolled ? "glass-strong" : "bg-transparent"
          }`}
        >
          <button
            data-cursor
            aria-label="Zapnova Games home"
            onClick={() => {
              play("click");
              scrollToId("top");
            }}
          >
            <Logo />
          </button>

          {/* desktop links */}
          <div className="hidden items-center gap-8 md:flex">
            {nav.links.map((l) => (
              <button
                key={l.href}
                data-cursor
                onClick={() => go(l.href)}
                onMouseEnter={() => play("hover")}
                className="group relative font-body text-sm text-mist/75 transition-colors hover:text-mist"
              >
                {l.label}
                <span className="absolute -bottom-1 left-0 h-px w-0 bg-electric transition-all duration-300 group-hover:w-full" />
              </button>
            ))}
            <GlowButton
              href={nav.cta.href}
              onClick={() => scrollToId(nav.cta.href)}
              className="!h-11 !px-5"
            >
              {nav.cta.label}
            </GlowButton>
          </div>

          {/* mobile trigger */}
          <button
            data-cursor
            aria-label="Open menu"
            onClick={() => {
              play("click");
              setMenuOpen(true);
            }}
            className="glass-strong flex h-11 w-11 items-center justify-center rounded-full border border-electric/30 text-mist shadow-[0_0_18px_-6px_rgba(39,232,255,0.5)] md:hidden"
          >
            <Menu className="h-5 w-5" strokeWidth={2.5} />
          </button>
        </nav>
      </motion.header>

      {/* mobile overlay menu */}
      <AnimatePresence>
        {menuOpen ? (
          <motion.div
            className="glass-strong fixed inset-0 z-[80] flex flex-col bg-void/85 p-6 md:hidden"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.35 }}
          >
            <div className="flex items-center justify-between">
              <Logo />
              <button
                aria-label="Close menu"
                data-cursor
                onClick={() => {
                  play("click");
                  setMenuOpen(false);
                }}
                className="flex h-10 w-10 items-center justify-center rounded-full text-mist"
              >
                <X className="h-6 w-6" />
              </button>
            </div>

            <div className="flex flex-1 flex-col justify-center gap-3">
              {[...nav.links, nav.cta].map((l, i) => (
                <motion.button
                  key={l.href}
                  onClick={() => go(l.href)}
                  initial={{ opacity: 0, x: -30 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.08 * i + 0.1 }}
                  className="text-left font-display text-4xl font-semibold tracking-tight text-mist"
                >
                  {l.label}
                </motion.button>
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
