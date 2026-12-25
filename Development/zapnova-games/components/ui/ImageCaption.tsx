import type { ReactNode } from "react";

/**
 * Consistent image caption: a bottom scrim + eyebrow + title + one-line
 * description. Drop inside a relative image frame (e.g. FramedShot children).
 */
export function ImageCaption({
  eyebrow,
  title,
  desc,
  className = "",
}: {
  eyebrow?: string;
  title: string;
  desc?: ReactNode;
  className?: string;
}) {
  return (
    <>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-void via-void/55 to-transparent" />
      <div className={`absolute inset-x-0 bottom-0 p-5 md:p-6 ${className}`}>
        {eyebrow ? (
          <span className="kicker text-electric/80">{eyebrow}</span>
        ) : null}
        <h3 className="mt-2 font-display text-lg font-semibold text-mist md:text-xl">
          {title}
        </h3>
        {desc ? (
          <p className="mt-1.5 max-w-md text-sm leading-relaxed text-mist/70">
            {desc}
          </p>
        ) : null}
      </div>
    </>
  );
}
