"use client";

import { motion } from "motion/react";
import { staggerContainer } from "@/lib/animations";
import { cn } from "@/lib/utils";
import { useAnimationTrigger } from "@/hooks/useAnimationTrigger";

interface StaggerChildrenProps {
  children: React.ReactNode;
  className?: string;
}

export function StaggerChildren({ children, className }: StaggerChildrenProps) {
  const animateState = useAnimationTrigger();

  return (
    <motion.div
      variants={staggerContainer}
      initial="hidden"
      animate={animateState}
      className={cn(className)}
    >
      {children}
    </motion.div>
  );
}
