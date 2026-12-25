"use client";

import { type ReactNode } from "react";
import { MotionConfig } from "motion/react";
import { EASE } from "@/lib/animations";
import { SiteProvider } from "./SiteProvider";
import { SmoothScrollProvider } from "./SmoothScrollProvider";
import { Preloader } from "@/components/sections/Preloader";
import { Cursor } from "@/components/ui/Cursor";
import { SoundToggle } from "@/components/ui/SoundToggle";
import { TrailerModal } from "@/components/ui/TrailerModal";
import { ScanlineOverlay } from "@/components/fx/ScanlineOverlay";
import { HudFrame } from "@/components/fx/HudFrame";

/** Global client shell: motion config, sound, smooth scroll, and floating UI. */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <SiteProvider>
      <MotionConfig reducedMotion="user" transition={{ ease: EASE.cinematic }}>
        <SmoothScrollProvider>
          <Preloader />
          <ScanlineOverlay />
          <HudFrame />
          <Cursor />
          <SoundToggle />
          <TrailerModal />
          {children}
        </SmoothScrollProvider>
      </MotionConfig>
    </SiteProvider>
  );
}
