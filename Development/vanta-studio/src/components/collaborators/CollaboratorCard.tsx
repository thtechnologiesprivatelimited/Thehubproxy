"use client";

import { motion } from "motion/react";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import type { Collaborator } from "@/types";

interface CollaboratorCardProps {
  collaborator: Collaborator;
}

export function CollaboratorCard({ collaborator }: CollaboratorCardProps) {
  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      whileHover={{ y: -6 }}
      className="group rounded-[1.5rem] bg-white border border-white/60 shadow-xl shadow-black/[0.06] p-6 hover:shadow-2xl hover:shadow-sky-500/[0.08] hover:border-sky-100 transition-all duration-300"
    >
      <div className="flex items-start gap-4 mb-4">
        <Avatar name={collaborator.name} size="lg" />
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-vanta-950 truncate font-[family-name:var(--font-inter)]">
            {collaborator.name}
          </h3>
          <p className="text-sm text-sky-500 font-medium font-[family-name:var(--font-inter)]">
            {collaborator.role}
          </p>
          <p className="text-xs text-vanta-400 mt-0.5 font-[family-name:var(--font-inter)]">
            {collaborator.company}
          </p>
        </div>
      </div>

      <p className="text-sm text-vanta-500 leading-relaxed mb-4 line-clamp-2 font-[family-name:var(--font-inter)]">
        {collaborator.description}
      </p>

      <div className="flex items-center justify-between">
        <div className="flex flex-wrap gap-1.5">
          {collaborator.specialties.slice(0, 2).map((s) => (
            <Badge key={s} className="text-[10px]">
              {s}
            </Badge>
          ))}
        </div>
      </div>

      <div className="mt-4 pt-4 border-t border-sky-50 flex items-center justify-between">
        <span className="text-xs text-vanta-400 font-[family-name:var(--font-inter)]">
          {collaborator.location}
        </span>
        <a
          href={collaborator.website}
          className="text-xs font-medium text-vanta-400 hover:text-sky-500 transition-colors opacity-0 group-hover:opacity-100 font-[family-name:var(--font-inter)]"
        >
          Visit &rarr;
        </a>
      </div>
    </motion.div>
  );
}
