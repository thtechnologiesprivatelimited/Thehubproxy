"use client";

import { useEffect, useState } from "react";
import { motion, useMotionValue, useSpring } from "motion/react";
import { useIsTouch, useReducedMotion } from "@/lib/hooks";

/** Targeting-reticle cursor: a core dot + corner brackets that lock on over
 *  interactive targets, plus a contextual label from `data-cursor-label`. */
export function Cursor() {
  const isTouch = useIsTouch();
  const reduced = useReducedMotion();
  const enabled = !isTouch && !reduced;

  const [hovering, setHovering] = useState(false);
  const [down, setDown] = useState(false);
  const [visible, setVisible] = useState(false);
  const [label, setLabel] = useState<string | null>(null);

  const x = useMotionValue(-100);
  const y = useMotionValue(-100);
  const rx = useSpring(x, { stiffness: 350, damping: 28, mass: 0.5 });
  const ry = useSpring(y, { stiffness: 350, damping: 28, mass: 0.5 });

  useEffect(() => {
    if (!enabled) return;
    document.documentElement.classList.add("has-custom-cursor");

    const move = (e: PointerEvent) => {
      x.set(e.clientX);
      y.set(e.clientY);
      if (!visible) setVisible(true);
    };
    const over = (e: MouseEvent) => {
      const t = e.target as Element | null;
      setHovering(!!t?.closest?.("a, button, [data-cursor]"));
      const labelled = t?.closest?.("[data-cursor-label]");
      setLabel(labelled ? labelled.getAttribute("data-cursor-label") : null);
    };
    const onDown = () => setDown(true);
    const onUp = () => setDown(false);
    const leave = () => setVisible(false);

    window.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("mouseover", over);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    document.addEventListener("mouseleave", leave);

    return () => {
      document.documentElement.classList.remove("has-custom-cursor");
      window.removeEventListener("pointermove", move);
      document.removeEventListener("mouseover", over);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      document.removeEventListener("mouseleave", leave);
    };
  }, [enabled, visible, x, y]);

  if (!enabled) return null;

  const active = hovering || !!label;
  const size = active ? 52 : 26;

  return (
    <div
      className="pointer-events-none fixed inset-0 z-[9999] hidden md:block"
      aria-hidden
      style={{ opacity: visible ? 1 : 0, transition: "opacity 0.3s" }}
    >
      {/* core dot */}
      <motion.div
        className="absolute h-1.5 w-1.5 rounded-full bg-electric"
        style={{ x, y, translateX: "-50%", translateY: "-50%" }}
        animate={{ scale: down ? 0.5 : 1 }}
        transition={{ duration: 0.15 }}
      />
      {/* reticle */}
      <motion.div
        className="absolute"
        style={{ x: rx, y: ry, translateX: "-50%", translateY: "-50%" }}
        animate={{
          width: size,
          height: size,
          opacity: active ? 1 : 0.5,
          rotate: active ? 0 : 45,
          scale: down ? 0.85 : 1,
        }}
        transition={{ type: "spring", stiffness: 260, damping: 22 }}
      >
        {[
          "left-0 top-0 border-l-2 border-t-2",
          "right-0 top-0 border-r-2 border-t-2",
          "left-0 bottom-0 border-l-2 border-b-2",
          "right-0 bottom-0 border-r-2 border-b-2",
        ].map((c) => (
          <span
            key={c}
            className={`absolute h-2 w-2 border-electric ${c}`}
            style={{
              filter: active
                ? "drop-shadow(0 0 4px rgba(39,232,255,0.8))"
                : "none",
            }}
          />
        ))}
        {label ? (
          <span className="absolute left-1/2 top-full mt-2 -translate-x-1/2 whitespace-nowrap rounded-full bg-electric px-2 py-0.5 font-hud text-[0.5rem] tracking-widest text-void">
            {label}
          </span>
        ) : null}
      </motion.div>
    </div>
  );
}
