"use client";

import { cn } from "@/lib/utils";
import { motion } from "motion/react";

interface CardProps {
  children: React.ReactNode;
  className?: string;
  hover?: boolean;
}

export function Card({ children, className, hover = true }: CardProps) {
  return (
    <motion.div
      whileHover={hover ? { y: -4, transition: { duration: 0.3, ease: [0.16, 1, 0.3, 1] } } : undefined}
      className={cn(
        "rounded-[1.5rem] bg-white/10 backdrop-blur-md border border-white/15 shadow-lg shadow-black/10 p-6 md:p-8 transition-all duration-300",
        hover && "hover:bg-white/15 hover:border-white/25 hover:shadow-xl hover:shadow-white/[0.08]",
        className
      )}
    >
      {children}
    </motion.div>
  );
}
