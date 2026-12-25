"use client";

import { cn } from "@/lib/utils";
import { motion } from "motion/react";

const filters = [
  { label: "All", value: "all" },
  { label: "Design", value: "design" },
  { label: "Engineering", value: "engineering" },
  { label: "Strategy", value: "strategy" },
  { label: "Brand", value: "brand" },
];

interface FilterTabsProps {
  active: string;
  onChange: (value: string) => void;
}

export function FilterTabs({ active, onChange }: FilterTabsProps) {
  return (
    <div className="flex flex-wrap gap-2 mb-10 md:mb-12">
      {filters.map((filter) => (
        <button
          key={filter.value}
          onClick={() => onChange(filter.value)}
          className={cn(
            "relative px-5 py-2 rounded-full text-sm font-medium transition-colors duration-200 cursor-pointer font-[family-name:var(--font-inter)]",
            active === filter.value
              ? "text-white"
              : "text-vanta-500 hover:text-sky-600 bg-sky-50 hover:bg-sky-100"
          )}
        >
          {active === filter.value && (
            <motion.div
              layoutId="activeFilter"
              className="absolute inset-0 bg-sky-500 rounded-full"
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            />
          )}
          <span className="relative z-10">{filter.label}</span>
        </button>
      ))}
    </div>
  );
}
