"use client";

import { AtSign, MessageCircle, MonitorPlay, Send } from "lucide-react";
import { Logo } from "@/components/ui/Logo";
import { useSite } from "@/components/providers/SiteProvider";
import { brand } from "@/lib/site";

const COLUMNS = [
  { title: "Game", items: ["Overview", "Chapters", "Trailer", "Wishlist"] },
  { title: "Studio", items: ["About Zapnova", "Careers", "Press Kit", "Contact"] },
  { title: "Legal", items: ["Privacy", "Terms", "Cookies"] },
];

const SOCIALS = [
  { Icon: MonitorPlay, label: "YouTube" },
  { Icon: Send, label: "X" },
  { Icon: MessageCircle, label: "Discord" },
  { Icon: AtSign, label: "Instagram" },
];

export function Footer() {
  const { play } = useSite();

  return (
    <footer className="relative w-full overflow-hidden border-t border-white/10 bg-slate">
      <div
        className="absolute inset-x-0 top-0 h-px"
        style={{
          background:
            "linear-gradient(90deg, transparent, rgba(39,232,255,0.6), transparent)",
        }}
      />

      <div className="mx-auto max-w-7xl px-5 py-16 md:px-8 md:py-20">
        <div className="grid gap-12 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div>
            <Logo />
            <p className="mt-5 max-w-xs text-sm leading-relaxed text-ash">
              {brand.tagline} A cinematic colony-builder from {brand.studio}.
            </p>
            <div className="mt-6 flex gap-3">
              {SOCIALS.map(({ Icon, label }) => (
                <a
                  key={label}
                  href="#"
                  aria-label={label}
                  data-cursor
                  onMouseEnter={() => play("hover")}
                  className="glass flex h-10 w-10 items-center justify-center rounded-full text-mist/70 transition-colors hover:text-electric"
                >
                  <Icon className="h-4 w-4" />
                </a>
              ))}
            </div>
            <p className="mt-6 font-hud text-[0.6rem] uppercase tracking-[0.2em] text-ash">
              Early Access 2026 · PC · Steam
            </p>
          </div>

          {COLUMNS.map((col) => (
            <div key={col.title}>
              <h4 className="kicker text-ash">{col.title}</h4>
              <ul className="mt-4 space-y-3">
                {col.items.map((item) => (
                  <li key={item}>
                    <a
                      href="#"
                      data-cursor
                      onMouseEnter={() => play("hover")}
                      className="text-sm text-mist/70 transition-colors hover:text-mist"
                    >
                      {item}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-14 flex flex-col items-start justify-between gap-4 border-t border-white/10 pt-6 text-xs text-ash md:flex-row md:items-center">
          <p>
            © {2026} {brand.studio}. All rights reserved.
          </p>
          <p className="font-hud tracking-widest">
            BROADCAST FROM THE NOVA SYSTEM
          </p>
        </div>
      </div>

      {/* giant brand sign-off */}
      <div
        aria-hidden
        className="pointer-events-none select-none overflow-hidden px-4 pb-6"
      >
        <div
          className="text-center font-display font-bold leading-[0.75] text-white/[0.04]"
          style={{ fontSize: "clamp(2.6rem, 15vw, 13rem)", letterSpacing: "-0.04em" }}
        >
          NOVA ORIGIN
        </div>
      </div>
    </footer>
  );
}
