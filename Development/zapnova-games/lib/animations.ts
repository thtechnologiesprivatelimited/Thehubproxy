import type { Variants } from "motion/react";

/** Cinematic easing curves, shared between Framer Motion and hand-written CSS/GSAP. */
export const EASE = {
  cinematic: [0.16, 1, 0.3, 1] as const,
  expo: [0.19, 1, 0.22, 1] as const,
  soft: [0.4, 0, 0.2, 1] as const,
};

/** Standard reveal: rise + fade. */
export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 40 },
  show: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.9, ease: EASE.cinematic },
  },
};

/** Blur-in reveal for headline lines. */
export const lineReveal: Variants = {
  hidden: { opacity: 0, y: "110%" },
  show: {
    opacity: 1,
    y: "0%",
    transition: { duration: 1.1, ease: EASE.expo },
  },
};

/** Stagger container. */
export const stagger = (staggerChildren = 0.08, delayChildren = 0): Variants => ({
  hidden: {},
  show: {
    transition: { staggerChildren, delayChildren },
  },
});

/** Slow scale/settle for cinematic image reveals. */
export const imageSettle: Variants = {
  hidden: { opacity: 0, scale: 1.12 },
  show: {
    opacity: 1,
    scale: 1,
    transition: { duration: 1.4, ease: EASE.cinematic },
  },
};

/** Default viewport config for `whileInView` reveals. */
export const inView = { once: true, margin: "0px 0px -18% 0px" } as const;
