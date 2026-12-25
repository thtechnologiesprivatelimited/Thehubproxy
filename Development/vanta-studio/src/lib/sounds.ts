"use client";

/**
 * Micro-interaction sound effects using Web Audio API.
 * All sounds are synthesized — no audio files needed.
 */

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx || ctx.state === "closed") {
    try {
      ctx = new AudioContext();
    } catch {
      return null;
    }
  }
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

/* ── Hover — soft high-pitched tick ──────────────────────── */
export function playHover() {
  const ac = getCtx();
  if (!ac) return;
  const now = ac.currentTime;

  const osc = ac.createOscillator();
  const gain = ac.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(1800, now);
  osc.frequency.exponentialRampToValueAtTime(2400, now + 0.04);

  gain.gain.setValueAtTime(0.03, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

  osc.connect(gain).connect(ac.destination);
  osc.start(now);
  osc.stop(now + 0.06);
}

/* ── Click — slightly deeper, satisfying pop ─────────────── */
export function playClick() {
  const ac = getCtx();
  if (!ac) return;
  const now = ac.currentTime;

  const osc = ac.createOscillator();
  const gain = ac.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(600, now);
  osc.frequency.exponentialRampToValueAtTime(900, now + 0.05);

  gain.gain.setValueAtTime(0.05, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);

  osc.connect(gain).connect(ac.destination);
  osc.start(now);
  osc.stop(now + 0.08);
}

/* ── Section transition — gentle whoosh/sweep ────────────── */
export function playSectionTransition(direction: "up" | "down") {
  const ac = getCtx();
  if (!ac) return;
  const now = ac.currentTime;

  const bufferSize = ac.sampleRate * 0.15;
  const buffer = ac.createBuffer(1, bufferSize, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    data[i] = (Math.random() * 2 - 1) * 0.5;
  }

  const noise = ac.createBufferSource();
  noise.buffer = buffer;

  const filter = ac.createBiquadFilter();
  filter.type = "bandpass";
  filter.Q.setValueAtTime(2, now);

  if (direction === "down") {
    filter.frequency.setValueAtTime(3000, now);
    filter.frequency.exponentialRampToValueAtTime(800, now + 0.12);
  } else {
    filter.frequency.setValueAtTime(800, now);
    filter.frequency.exponentialRampToValueAtTime(3000, now + 0.12);
  }

  const gain = ac.createGain();
  gain.gain.setValueAtTime(0.04, now);
  gain.gain.linearRampToValueAtTime(0.02, now + 0.06);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

  const ping = ac.createOscillator();
  const pingGain = ac.createGain();
  ping.type = "sine";
  ping.frequency.setValueAtTime(direction === "down" ? 880 : 1100, now);
  ping.frequency.exponentialRampToValueAtTime(direction === "down" ? 660 : 1320, now + 0.1);
  pingGain.gain.setValueAtTime(0.02, now);
  pingGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

  noise.connect(filter).connect(gain).connect(ac.destination);
  ping.connect(pingGain).connect(ac.destination);

  noise.start(now);
  noise.stop(now + 0.15);
  ping.start(now);
  ping.stop(now + 0.12);
}
