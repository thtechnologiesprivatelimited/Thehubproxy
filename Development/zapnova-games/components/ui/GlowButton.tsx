"use client";

import { type ComponentPropsWithoutRef, type ReactNode } from "react";
import { Magnetic } from "./Magnetic";
import { useSite } from "@/components/providers/SiteProvider";

type Variant = "primary" | "ghost";

interface BaseProps {
  children: ReactNode;
  variant?: Variant;
  icon?: ReactNode;
  className?: string;
  magnetic?: boolean;
  cursorLabel?: string;
}

type Props = BaseProps &
  Omit<ComponentPropsWithoutRef<"a">, "href" | "className" | "onClick"> & {
    href?: string;
    onClick?: () => void;
  };

const base =
  "group relative inline-flex h-14 items-center justify-center gap-3 overflow-hidden rounded-full px-7 font-display text-sm font-semibold tracking-wide transition-colors duration-300 will-change-transform";

const variants: Record<Variant, string> = {
  primary:
    "text-void bg-electric shadow-[0_0_40px_-8px_rgba(39,232,255,0.7)] hover:bg-cyan",
  ghost:
    "text-mist/85 border border-white/15 hover:border-electric/60 hover:text-mist",
};

export function GlowButton({
  children,
  variant = "primary",
  icon,
  className = "",
  magnetic = true,
  cursorLabel,
  href,
  onClick,
  ...rest
}: Props) {
  const { play } = useSite();

  const content = (
    <>
      {/* light sweep */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 -translate-x-full skew-x-[-20deg] bg-gradient-to-r from-transparent via-white/40 to-transparent transition-transform duration-700 ease-out group-hover:translate-x-full"
      />
      <span className="relative z-10 inline-flex items-center gap-2.5">
        {children}
        {icon}
      </span>
    </>
  );

  const shared = {
    className: `${base} ${variants[variant]} ${className}`,
    "data-cursor": true,
    "data-cursor-label": cursorLabel,
    onMouseEnter: () => play("hover"),
    onClick: () => {
      play("click");
      onClick?.();
    },
  } as const;

  const el = href ? (
    <a href={href} {...rest} {...shared}>
      {content}
    </a>
  ) : (
    <button type="button" {...shared}>
      {content}
    </button>
  );

  return magnetic ? <Magnetic strength={0.5}>{el}</Magnetic> : el;
}
