/**
 * Solid-color text with a CSS RGB-split glitch on hover (see `.glitch` in
 * globals.css). Use for solid labels — not for gradient-clipped text.
 */
export function GlitchText({
  children,
  className = "",
}: {
  children: string;
  className?: string;
}) {
  return (
    <span className={`glitch ${className}`} data-text={children}>
      {children}
    </span>
  );
}
