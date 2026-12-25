import { HudLabel } from "@/components/ui/HudLabel";
import { Reveal, RevealText } from "@/components/ui/RevealText";
import type { ChapterMeta } from "@/lib/site";

/** Oversized ghost index number that sits behind a chapter. */
export function GhostIndex({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute select-none font-display font-bold leading-none text-white/[0.035] ${className}`}
      style={{ fontSize: "clamp(9rem, 26vw, 22rem)" }}
    >
      {value}
    </span>
  );
}

/** Shared chapter heading block: eyebrow + oversized title + body. */
export function ChapterHeading({
  meta,
  align = "left",
  className = "",
}: {
  meta: ChapterMeta;
  align?: "left" | "center";
  className?: string;
}) {
  const centered = align === "center";
  return (
    <div className={`${centered ? "text-center" : ""} ${className}`}>
      <HudLabel index={meta.index} align={align}>
        {meta.kicker}
      </HudLabel>
      <RevealText
        as="h2"
        text={meta.title}
        className="text-chapter mt-5 font-display font-bold text-gradient"
      />
      {meta.deck ? (
        <Reveal delay={0.1}>
          <p className={`text-deck mt-5 max-w-2xl ${centered ? "mx-auto" : ""}`}>
            {meta.deck}
          </p>
        </Reveal>
      ) : null}
      <Reveal delay={0.18}>
        <p className={`text-body mt-4 max-w-2xl ${centered ? "mx-auto" : ""}`}>
          {meta.body}
        </p>
      </Reveal>
      {meta.readouts?.length ? (
        <Reveal delay={0.26}>
          <div
            className={`mt-7 flex flex-wrap gap-x-8 gap-y-3 ${
              centered ? "justify-center" : ""
            }`}
          >
            {meta.readouts.map((r) => (
              <div key={r.k} className="flex items-baseline gap-2">
                <span className="font-hud text-base font-medium text-electric">
                  {r.v}
                </span>
                <span className="kicker text-ash">{r.k}</span>
              </div>
            ))}
          </div>
        </Reveal>
      ) : null}
    </div>
  );
}
