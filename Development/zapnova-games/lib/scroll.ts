import type Lenis from "lenis";

declare global {
  interface Window {
    __lenis?: Lenis | null;
  }
}

/** Smoothly scroll to an element id (with or without leading '#'). Falls back to native. */
export function scrollToId(id: string) {
  if (typeof document === "undefined") return;
  const el = document.getElementById(id.replace(/^#/, ""));
  if (!el) return;
  const lenis = window.__lenis;
  if (lenis) lenis.scrollTo(el, { duration: 1.4, offset: 0 });
  else el.scrollIntoView({ behavior: "smooth", block: "start" });
}
