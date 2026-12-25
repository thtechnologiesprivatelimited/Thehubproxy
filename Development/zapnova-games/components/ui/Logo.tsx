import { brand } from "@/lib/site";

/** The Nova mark — a collapsing-star sparkle inside a thin orbital ring. */
export function NovaGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden
      className={className}
    >
      <circle
        cx="16"
        cy="16"
        r="11"
        stroke="currentColor"
        strokeWidth="1"
        opacity="0.35"
      />
      <circle cx="16" cy="16" r="14.5" stroke="currentColor" strokeWidth="0.5" opacity="0.15" />
      <path
        d="M16 1.5 L18.4 13.6 L30.5 16 L18.4 18.4 L16 30.5 L13.6 18.4 L1.5 16 L13.6 13.6 Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Studio wordmark for nav / footer. */
export function Logo({
  className = "",
  showLabel = true,
}: {
  className?: string;
  showLabel?: boolean;
}) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <NovaGlyph className="h-6 w-6 text-electric drop-shadow-[0_0_10px_rgba(39,232,255,0.5)]" />
      <span className="font-display text-[0.95rem] font-bold tracking-[0.28em] text-mist">
        ZAPNOVA
      </span>
      {showLabel ? (
        <span className="kicker mt-[1px] hidden text-ash sm:inline">Games</span>
      ) : null}
      <span className="sr-only">{brand.studio}</span>
    </span>
  );
}
