"use client";

import { useState } from "react";
import { AnimatePresence } from "motion/react";
import { collaborators } from "@/lib/data";
import { FilterTabs } from "./FilterTabs";
import { CollaboratorCard } from "./CollaboratorCard";

export function CollaboratorGrid() {
  const [filter, setFilter] = useState("all");

  const filtered =
    filter === "all"
      ? collaborators
      : collaborators.filter((c) => c.category === filter);

  return (
    <div>
      <FilterTabs active={filter} onChange={setFilter} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
        <AnimatePresence mode="popLayout">
          {filtered.map((collab) => (
            <CollaboratorCard key={collab.id} collaborator={collab} />
          ))}
        </AnimatePresence>
      </div>

      {filtered.length === 0 && (
        <div className="text-center py-20">
          <p className="text-vanta-400 font-[family-name:var(--font-inter)]">
            No collaborators found in this category.
          </p>
        </div>
      )}
    </div>
  );
}
