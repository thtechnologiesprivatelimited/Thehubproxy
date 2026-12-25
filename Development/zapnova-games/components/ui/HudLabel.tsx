import type { ReactNode } from "react";

/** Editorial eyebrow: optional monospace index + hairline + tracked kicker. */
export function HudLabel({
  index,
  children,
  className = "",
  align = "left",
}: {
  index?: string;
  children: ReactNode;
  className?: string;
  align?: "left" | "center";
}) {
  return (
    <div
      className={`flex items-center gap-3 ${
        align === "center" ? "justify-center" : ""
      } ${className}`}
    >
      {index ? (
        <span className="font-hud text-xs font-medium text-electric text-glow-cyan">
          {index}
        </span>
      ) : null}
      <span className="h-px w-10 bg-gradient-to-r from-electric/70 to-transparent" />
      <span className="kicker text-ash">{children}</span>
    </div>
  );
}
