"use client";

/** Deterministic pseudo-random so SSR and client render identically. */
const rnd = (n: number) => {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
};

/** Floating dust motes rising through the scene (CSS-driven, GPU-friendly). */
export function ParticleField({
  count = 26,
  className = "",
}: {
  count?: number;
  className?: string;
}) {
  // Pre-round to short strings so the browser doesn't re-round them and
  // trip a hydration mismatch on the inline styles.
  const motes = Array.from({ length: count }, (_, i) => ({
    left: (rnd(i + 1) * 100).toFixed(2),
    top: (rnd(i + 13) * 100).toFixed(2),
    size: (1 + rnd(i + 5) * 2.4).toFixed(2),
    delay: (rnd(i + 3) * 6).toFixed(2),
    dur: (6 + rnd(i + 9) * 8).toFixed(2),
    bright: rnd(i + 21) > 0.8,
  }));

  return (
    <div
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}
      aria-hidden
    >
      {motes.map((m, i) => (
        <span
          key={i}
          className="animate-drift absolute rounded-full"
          style={{
            left: `${m.left}%`,
            top: `${m.top}%`,
            width: `${m.size}px`,
            height: `${m.size}px`,
            background: m.bright ? "var(--color-electric)" : "#ffffff",
            opacity: m.bright ? 0.7 : 0.28,
            boxShadow: m.bright
              ? "0 0 8px 1px rgba(39,232,255,0.6)"
              : "none",
            animationDelay: `${m.delay}s`,
            animationDuration: `${m.dur}s`,
          }}
        />
      ))}
    </div>
  );
}
