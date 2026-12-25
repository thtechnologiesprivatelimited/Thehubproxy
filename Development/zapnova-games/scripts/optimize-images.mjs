// Curate + optimize the Nova Origin renders into web-ready hero art.
//
// Reads full-res frames from SOURCE_DIR, downscales to 2560w JPEGs (next/image
// then generates responsive/AVIF/WebP variants on demand), and writes them to
// public/assets/screenshots with stable, semantic names used by lib/assets.ts.
//
// Usage:  node scripts/optimize-images.mjs  [sourceDir]

import { access, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import sharp from "sharp";

const SOURCE_DIR =
  process.argv[2] || join(homedir(), "Downloads", "Screenshots");
const OUT_DIR = join(process.cwd(), "public", "assets", "screenshots");
// WebP @ 1920w is 2–4× lighter than the old 2560w JPEGs — critical since the
// static export serves these as-is (no on-demand resizing) to phones.
const WIDTH = 1920;
const QUALITY = 72;

// semantic name  ->  source frame number in the "Image Sequence_###_0000.jpg" set
const MAP = {
  "hero-homeworld": "030",
  "newworld-arrival": "002",
  "build-night": "018",
  "build-sprawl": "023",
  "build-logistics": "036",
  "build-habitat": "028",
  "explore-flora": "013",
  mascot: "008",
  // Chapter 03 — Explore
  "explore-discovery": "009",
  "explore-uncharted": "003",
  // Chapter 04 — Automation
  "automation-extractor": "011",
  "automation-refinery": "004",
  // Chapter 05 — Expand
  "expand-metropolis": "021",
  "expand-daylight": "015",
  "expand-bioluminescent": "017",
  "expand-dusk": "007",
};

const srcFor = (num) => join(SOURCE_DIR, `Image Sequence_${num}_0000.jpg`);

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (!(await exists(SOURCE_DIR))) {
    console.error(`✗ Source dir not found: ${SOURCE_DIR}`);
    console.error("  Pass a path: node scripts/optimize-images.mjs <dir>");
    process.exit(1);
  }

  await mkdir(OUT_DIR, { recursive: true });

  const available = new Set(await readdir(SOURCE_DIR));
  let ok = 0;
  const missing = [];

  for (const [name, num] of Object.entries(MAP)) {
    const from = srcFor(num);
    if (!available.has(`Image Sequence_${num}_0000.jpg`)) {
      missing.push(`${name} (frame ${num})`);
      continue;
    }
    const to = join(OUT_DIR, `${name}.webp`);
    const info = await sharp(from)
      .resize({ width: WIDTH, withoutEnlargement: true })
      .webp({ quality: QUALITY, effort: 5 })
      .toFile(to);
    console.log(`✓ ${name}.webp  ${info.width}×${info.height}  ${(info.size / 1024).toFixed(0)}kb`);
    ok++;
  }

  console.log(`\nDone: ${ok} images → public/assets/screenshots`);
  if (missing.length) console.warn(`⚠ Missing sources: ${missing.join(", ")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
