"use client";

import { cn } from "@/lib/utils";
import { FadeIn } from "@/components/animations/FadeIn";

interface SectionHeadingProps {
  overline?: string;
  headline: string;
  subtitle?: string;
  align?: "left" | "center";
  className?: string;
}

export function SectionHeading({
  overline,
  headline,
  subtitle,
  align = "center",
  className,
}: SectionHeadingProps) {
  return (
    <FadeIn>
      <div
        className={cn(
          "mb-16 md:mb-20",
          align === "center" && "text-center",
          className
        )}
      >
        {overline && (
          <p className="mb-4 text-xs font-medium uppercase tracking-[0.2em] text-sky-500 font-[family-name:var(--font-inter)]">
            {overline}
          </p>
        )}
        <h2 className="text-3xl md:text-4xl lg:text-5xl font-[family-name:var(--font-sansita)] text-vanta-950 leading-[1.1]">
          {headline}
        </h2>
        {subtitle && (
          <p className="mt-5 max-w-2xl text-lg text-vanta-500 font-[family-name:var(--font-inter)] leading-relaxed mx-auto">
            {subtitle}
          </p>
        )}
      </div>
    </FadeIn>
  );
}
