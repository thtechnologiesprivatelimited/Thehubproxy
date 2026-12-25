"use client";

import { motion } from "motion/react";
import { fadeInUp } from "@/lib/animations";
import { EXPO_OUT } from "@/lib/animations";
import { cn } from "@/lib/utils";
import { useAnimationTrigger } from "@/hooks/useAnimationTrigger";

interface FadeInProps {
  children: React.ReactNode;
  className?: string;
  delay?: number;
}

export function FadeIn({ children, className, delay = 0 }: FadeInProps) {
  const animateState = useAnimationTrigger();

  return (
    <motion.div
      variants={{
        ...fadeInUp,
        visible: {
          ...fadeInUp.visible,
          transition: {
            duration: 0.6,
            ease: EXPO_OUT,
            delay: delay + 0.2,
          },
        },
      }}
      initial="hidden"
      animate={animateState}
      className={cn(className)}
    >
      {children}
    </motion.div>
  );
}
