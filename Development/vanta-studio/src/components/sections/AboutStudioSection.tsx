"use client";

import { useRef, useEffect, useState } from "react";
import { useInView } from "motion/react";
import { Container } from "@/components/ui/Container";
import { FadeIn } from "@/components/animations/FadeIn";
import { TextReveal } from "@/components/animations/TextReveal";

const stats = [
  { value: 8, suffix: "+", label: "years of building" },
  { value: 120, suffix: "+", label: "products shipped" },
  { value: 40, suffix: "+", label: "teams we've helped" },
  { value: 15, suffix: "", label: "people, 4 continents" },
];

function AnimatedNumber({
  value,
  suffix,
  inView,
}: {
  value: number;
  suffix: string;
  inView: boolean;
}) {
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    if (!inView) return;

    const duration = 1500;
    const startTime = Date.now();

    function tick() {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(Math.round(eased * value));
      if (progress < 1) requestAnimationFrame(tick);
    }

    tick();
  }, [inView, value]);

  return (
    <span>
      {display}
      {suffix}
    </span>
  );
}

export function AboutStudioSection() {
  const statsRef = useRef<HTMLDivElement>(null);
  const inView = useInView(statsRef, { once: true, margin: "-100px" });

  return (
    <section id="about" className="min-h-screen py-24 md:py-32 relative overflow-hidden flex flex-col justify-center">
      {/* Floating decorative shapes */}
      <div className="absolute top-20 right-[8%] w-16 h-16 rounded-2xl bg-white/10 rotate-12 pointer-events-none animate-float-slow" />
      <div className="absolute bottom-32 left-[5%] w-12 h-12 rounded-full bg-white/8 pointer-events-none animate-float" />
      <div className="absolute top-1/2 right-[3%] w-10 h-10 rounded-lg bg-white/8 -rotate-6 pointer-events-none animate-float-slow" />

      <Container className="relative z-10">
        <div className="grid lg:grid-cols-12 gap-8 lg:gap-16 items-start">
          {/* Left — editorial statement */}
          <div className="lg:col-span-5">
            <TextReveal
              text="We started with a belief: the best software disappears into the experience."
              as="h2"
              className="text-3xl md:text-4xl lg:text-5xl text-white leading-[1.1] tracking-tight"
            />
          </div>

          {/* Right — description + stats */}
          <div className="lg:col-span-7">
            <FadeIn delay={0.1}>
              <p className="text-lg text-white/60 leading-relaxed font-[family-name:var(--font-inter)]">
                Vanta Studio is a digital product development agency founded by
                designers and engineers who believe the best software disappears
                into the experience. We&apos;re a distributed team spanning four
                continents, united by a shared obsession with craft and a belief
                that ambitious ideas deserve world-class execution.
              </p>
            </FadeIn>
            <FadeIn delay={0.25}>
              <p className="mt-4 text-lg text-white/60 leading-relaxed font-[family-name:var(--font-inter)]">
                We partner with startups, scale-ups, and enterprise teams — not to
                just ship features, but to build products people genuinely love.
              </p>
            </FadeIn>
            <FadeIn delay={0.4}>
              <p className="mt-4 text-lg text-white/80 leading-relaxed font-[family-name:var(--font-inter)] font-medium">
                Eight years in, that belief hasn&apos;t changed. If anything, it&apos;s gotten louder.
              </p>
            </FadeIn>

            <div
              ref={statsRef}
              className="grid grid-cols-2 md:grid-cols-4 gap-4 md:gap-6 mt-8 md:mt-12"
            >
              {stats.map((stat, i) => (
                <FadeIn key={stat.label} delay={0.5 + i * 0.1}>
                  <div className="text-center md:text-left">
                    <p className="text-3xl md:text-4xl font-[family-name:var(--font-sansita)] text-amber-300">
                      <AnimatedNumber
                        value={stat.value}
                        suffix={stat.suffix}
                        inView={inView}
                      />
                    </p>
                    <p className="mt-1 text-sm text-white/50 font-[family-name:var(--font-inter)]">
                      {stat.label}
                    </p>
                  </div>
                </FadeIn>
              ))}
            </div>
          </div>
        </div>
      </Container>
    </section>
  );
}
