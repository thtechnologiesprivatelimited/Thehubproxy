"use client";

import { createContext, useContext } from "react";

const SectionContext = createContext(false);

export function SectionProvider({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}) {
  return <SectionContext.Provider value={active}>{children}</SectionContext.Provider>;
}

export function useSectionActive() {
  return useContext(SectionContext);
}
