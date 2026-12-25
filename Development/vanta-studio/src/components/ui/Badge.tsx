import { cn } from "@/lib/utils";

interface BadgeProps {
  children: React.ReactNode;
  variant?: "default" | "sky" | "mint" | "coral";
  className?: string;
}

const variants = {
  default: "bg-white/10 text-white/70",
  sky: "bg-white/15 text-white/80",
  mint: "bg-white/15 text-white/80",
  coral: "bg-white/15 text-white/80",
};

export function Badge({ children, variant = "default", className }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-3 py-1 text-xs font-medium font-[family-name:var(--font-inter)]",
        variants[variant],
        className
      )}
    >
      {children}
    </span>
  );
}
