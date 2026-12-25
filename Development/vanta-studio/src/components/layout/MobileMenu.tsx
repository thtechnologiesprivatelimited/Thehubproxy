"use client";

import { useEffect } from "react";
import { motion } from "motion/react";
import Link from "next/link";
import { navLinks } from "@/lib/data";
import { Button } from "@/components/ui/Button";

interface MobileMenuProps {
  onClose: () => void;
}

export function MobileMenu({ onClose }: MobileMenuProps) {
  // Close on Escape key
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3 }}
      className="fixed inset-0 z-40 bg-white md:hidden"
    >
      <div className="flex flex-col items-center justify-center h-full gap-8 px-6">
        {navLinks.map((link, i) => (
          <motion.div
            key={link.href}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 + i * 0.05, duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          >
            <Link
              href={link.href}
              onClick={onClose}
              className="text-3xl font-[family-name:var(--font-sansita)] text-vanta-950 hover:text-sky-500 transition-colors"
            >
              {link.label}
            </Link>
          </motion.div>
        ))}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.4, duration: 0.4 }}
        >
          <Button href="#contact" size="lg" onClick={onClose}>
            Start a Project
          </Button>
        </motion.div>
      </div>
    </motion.div>
  );
}
