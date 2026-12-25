/** Brand + editorial copy. Frontend-only; all links are placeholders. */

export const brand = {
  studio: "Zapnova Games",
  game: "Nova Origin",
  tagline: "Build Humanity's Next Home.",
} as const;

export const hero = {
  eyebrow: "Zapnova Games · Colony Sim",
  descriptor:
    "A cinematic colony-builder set on a living alien world. Land, build, automate, and expand, one frontier at a time.",
  tags: ["Colony Sim", "Solo & Co-op", "Early Access 2026"],
} as const;

export const nav = {
  links: [
    { label: "World", href: "#chapter-01" },
    { label: "Colony", href: "#chapter-02" },
    { label: "Explore", href: "#chapter-03" },
    { label: "Trailer", href: "#watch-trailer" },
  ],
  cta: { label: "Wishlist", href: "#wishlist" },
} as const;

export interface Readout {
  k: string;
  v: string;
}

export interface ChapterMeta {
  id: string;
  index: string;
  kicker: string;
  title: string;
  /** Standfirst line shown between the title and body. */
  deck?: string;
  body: string;
  /** Small HUD data chips shown under the heading. */
  readouts?: Readout[];
}

export const chapters: ChapterMeta[] = [
  {
    id: "chapter-01",
    index: "01",
    kicker: "Chapter One",
    title: "A New World",
    deck: "The signal led us to a world no human has ever touched.",
    body: "Rust-red plains stretch to a horizon lit by a distant sun. Rivers of raw energy thread the canyons, and the air hums with something we don't yet understand. Nova Origin begins the moment your pod touches the dust. Everything after is yours to shape.",
    readouts: [
      { k: "Gravity", v: "0.71g" },
      { k: "Atmosphere", v: "Thin · CO₂" },
      { k: "Mean temp", v: "−34°C" },
    ],
  },
  {
    id: "chapter-02",
    index: "02",
    kicker: "Chapter Two",
    title: "Build the Colony",
    deck: "Turn a landing site into a city of light.",
    body: "Lay foundations, raise habitats, and route power through every district. Snap modular structures together, keep your colonists warm and breathing, and watch a fragile outpost harden into a home beneath an alien sky.",
    // Ch02 shows these as glass stat cards instead of inline readouts.
  },
  {
    id: "chapter-03",
    index: "03",
    kicker: "Chapter Three",
    title: "Explore",
    deck: "Everything past the colony walls is unmapped.",
    body: "Send rovers across shifting dunes, sweep the surface for rare minerals, and mark every anomaly the scanners flag. Each expedition redraws the map, pulling you closer to what the signal was really trying to warn us about.",
    readouts: [
      { k: "Mapped", v: "12%" },
      { k: "Anomalies", v: "3" },
      { k: "Range", v: "8.4km" },
    ],
  },
  {
    id: "chapter-04",
    index: "04",
    kicker: "Chapter Four",
    title: "Automation",
    deck: "Let the colony run itself while you dream bigger.",
    body: "Chain extractors to refineries, refineries to depots, and power to everything between. Build production lines that never sleep, so your hands stay free for the next frontier instead of the last one.",
  },
  {
    id: "chapter-05",
    index: "05",
    kicker: "Chapter Five",
    title: "Expand",
    deck: "One beacon becomes a civilization.",
    body: "Districts bleed into districts until the light reaches the mountains. Balance the grid, manage the sprawl, and stand for a moment in the glow of a city that didn't exist a hundred hours ago.",
  },
];

export interface RoadmapPhase {
  phase: string;
  title: string;
  when: string;
  status: "done" | "active" | "upcoming";
  items: string[];
}

export const roadmap: RoadmapPhase[] = [
  {
    phase: "Phase 01",
    title: "Closed Alpha",
    when: "Live now",
    status: "done",
    items: ["Core build loop", "First biome", "Rover recon"],
  },
  {
    phase: "Phase 02",
    title: "Early Access",
    when: "2026",
    status: "active",
    items: ["Automation & logistics", "Full campaign", "Steam launch"],
  },
  {
    phase: "Phase 03",
    title: "1.0 Launch",
    when: "TBA",
    status: "upcoming",
    items: ["Online co-op", "Mod support", "New star systems"],
  },
];

export const platforms = ["Steam", "Epic Games", "PlayStation 5", "Xbox Series"];

export const wishlistCount = "12,480";

export const closing = {
  features: [
    "Deep, modular base-building",
    "Automated production & logistics",
    "A living alien ecology",
    "Solo campaign & online co-op",
  ],
  platforms: ["PC", "Steam"],
  microcopy: "Wishlist on Steam to be notified the moment the first colony opens.",
} as const;

/** Placeholder external destinations. */
export const links = {
  steam: "#wishlist",
  discord: "#community",
  youtube: "#watch-trailer",
  x: "#",
} as const;
