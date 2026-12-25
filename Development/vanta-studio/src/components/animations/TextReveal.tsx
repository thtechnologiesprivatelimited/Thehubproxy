"use client";

import { motion } from "motion/react";
import { EXPO_OUT } from "@/lib/animations";
import { cn } from "@/lib/utils";
import { useAnimationTrigger } from "@/hooks/useAnimationTrigger";

interface TextRevealProps {
  text: string;
  className?: string;
  as?: "h1" | "h2" | "h3" | "p";
}

export function TextReveal({ text, className, as: Tag = "h1" }: TextRevealProps) {
  const words = text.split(" ");
  const animateState = useAnimationTrigger();

  return (
    <Tag className={cn("font-[family-name:var(--font-sansita)]", className)}>
      <motion.span
        initial="hidden"
        animate={animateState}
        variants={{
          hidden: {},
          visible: { transition: { staggerChildren: 0.04, delayChildren: 0.2 } },
        }}
      >
        {words.map((word, i) => (
          <span key={i} className="inline-block overflow-hidden">
            <motion.span
              className="inline-block"
              variants={{
                hidden: { y: "100%", opacity: 0 },
                visible: {
                  y: "0%",
                  opacity: 1,
                  transition: { duration: 0.5, ease: EXPO_OUT },
                },
              }}
            >
              {word}
            </motion.span>
            {i < words.length - 1 && "\u00A0"}
          </span>
        ))}
      </motion.span>
    </Tag>
  );
}
