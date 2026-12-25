"use client";

import { useState, useRef, useEffect } from "react";
import { useSectionActive } from "@/components/animations/SectionContext";

/**
 * Shared hook for section-aware animation triggering.
 * Returns the animation state ("hidden" | "visible") to pass to motion components.
 *
 * Ensures:
 * - Hidden state is painted first (via mounted flag)
 * - Animation triggers once when section becomes active
 * - Stays visible after animating (doesn't reset when scrolling away)
 */
export function useAnimationTrigger() {
  const isActive = useSectionActive();
  const [mounted, setMounted] = useState(false);
  const [hasAnimated, setHasAnimated] = useState(false);
  const activeRef = useRef(false);

  useEffect(() => { setMounted(true); }, []);

  useEffect(() => {
    if (isActive && !activeRef.current) {
      activeRef.current = true;
      setHasAnimated(true);
    }
  }, [isActive]);

  const shouldAnimate = hasAnimated || isActive;
  const animateState = mounted && shouldAnimate ? "visible" : "hidden";

  return animateState as "hidden" | "visible";
}
