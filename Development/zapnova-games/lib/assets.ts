/**
 * Asset manifest — single source of truth for imagery.
 *
 * Placeholders are curated, web-optimized frames from the Nova Origin renders
 * (see scripts/optimize-images.mjs). To swap in final assets later, drop the new
 * files into /public/assets/screenshots with the same names, or edit the `src`
 * paths below. Nothing else in the app references image paths directly.
 */

export interface Shot {
  src: string;
  /** intrinsic size of the optimized variant (16:9 @ 2560w) */
  w: number;
  h: number;
  alt: string;
}

const S = (name: string, alt: string): Shot => ({
  src: `/assets/screenshots/${name}.webp`,
  w: 1920,
  h: 1080,
  alt,
});

export const shots = {
  heroHomeworld: S(
    "hero-homeworld",
    "A frontier colony on an alien world, with Earth and a ringed gas giant rising over the horizon",
  ),
  arrival: S(
    "newworld-arrival",
    "Untouched alien terrain with a landing beacon and a river of glowing violet energy",
  ),
  buildNight: S(
    "build-night",
    "A colony at night, its modular buildings outlined in cyan and magenta light",
  ),
  buildSprawl: S(
    "build-sprawl",
    "A sprawling daytime colony across rust-red plains dotted with alien flora",
  ),
  buildLogistics: S(
    "build-logistics",
    "Top-down view of automated production platforms and logistics arms",
  ),
  buildHabitat: S(
    "build-habitat",
    "A close view of a habitat module glowing with neon trim",
  ),
  flora: S(
    "explore-flora",
    "An explorer overlooking bioluminescent alien flora along a shoreline",
  ),
  mascot: S("mascot", "The Nova Origin explorer unit standing on the frontier"),

  // Chapter 03 — Explore
  discovery: S(
    "explore-discovery",
    "An explorer mech and rover on the frontier beneath a rising blue world",
  ),
  uncharted: S(
    "explore-uncharted",
    "Uncharted terrain scattered with glowing mineral crystals and a landing beacon",
  ),

  // Chapter 04 — Automation
  extractor: S(
    "automation-extractor",
    "An automated mining rig extracting ore from the red desert",
  ),
  refinery: S(
    "automation-refinery",
    "A processing station projecting green energy beams across the surface",
  ),

  // Chapter 05 — Expand
  metropolis: S(
    "expand-metropolis",
    "A vast colony sprawling to the horizon beneath a ringed planet at night",
  ),
  expandDay: S(
    "expand-daylight",
    "A thriving daytime colony spread across the plains with alien gardens",
  ),
  bioluminescent: S(
    "expand-bioluminescent",
    "A glowing night colony surrounded by bioluminescent blue flora",
  ),
  dusk: S(
    "expand-dusk",
    "A domed settlement at dusk with distant mountains and a violet sky",
  ),
} as const;

export type ShotKey = keyof typeof shots;

/** Shared dark blur placeholder — images fade up over the void background. */
export const BLUR =
  "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='16'%20height='9'%3E%3Cdefs%3E%3ClinearGradient%20id='g'%20x1='0'%20y1='0'%20x2='1'%20y2='1'%3E%3Cstop%20offset='0'%20stop-color='%230b0b0f'/%3E%3Cstop%20offset='1'%20stop-color='%2317141c'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect%20width='16'%20height='9'%20fill='url(%23g)'/%3E%3C/svg%3E";

/** Ambient audio slot — drop a loop here later to light up the sound toggle. */
export const AMBIENT_SRC = ""; // e.g. "/assets/audio/ambient.mp3"
