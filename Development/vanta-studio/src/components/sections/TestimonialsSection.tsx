"use client";

import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Container } from "@/components/ui/Container";
import { Avatar } from "@/components/ui/Avatar";
import { FadeIn } from "@/components/animations/FadeIn";
import { TextReveal } from "@/components/animations/TextReveal";
import { cn } from "@/lib/utils";
import { testimonials } from "@/lib/data";

export function TestimonialsSection() {
  const [current, setCurrent] = useState(0);

  const next = useCallback(() => {
    setCurrent((c) => (c + 1) % testimonials.length);
  }, []);

  useEffect(() => {
    const timer = setInterval(next, 6000);
    return () => clearInterval(timer);
  }, [next]);

  const testimonial = testimonials[current];

  return (
    <section className="min-h-screen py-24 md:py-32 relative overflow-hidden flex flex-col justify-center">
      {/* Decorative gradient blobs */}
      <div className="absolute top-16 left-[10%] w-[350px] h-[350px] bg-white/5 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-16 right-[10%] w-[280px] h-[280px] bg-white/5 rounded-full blur-[100px] pointer-events-none" />

      <Container className="relative z-10">
        {/* Narrative opening */}
        <div className="text-center mb-12 md:mb-16 max-w-2xl mx-auto">
          <TextReveal
            text="The best compliment? When clients become collaborators."
            as="h2"
            className="text-3xl md:text-4xl lg:text-5xl text-white leading-[1.1] tracking-tight"
          />
        </div>

        <FadeIn delay={0.2}>
        <div className="max-w-4xl mx-auto text-center">
          <div className="relative min-h-[280px] md:min-h-[220px] flex items-center justify-center">
            <AnimatePresence mode="wait">
              <motion.div
                key={current}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -20 }}
                transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
              >
                {/* Quote mark */}
                <div className="text-5xl text-white/20 font-[family-name:var(--font-sansita)] leading-none mb-3">
                  &ldquo;
                </div>
                <blockquote className="text-xl md:text-2xl lg:text-3xl font-[family-name:var(--font-sansita)] text-white leading-snug">
                  {testimonial.quote}
                </blockquote>
                <div className="mt-8 flex items-center justify-center gap-4">
                  <Avatar name={testimonial.author} size="sm" />
                  <div className="text-left">
                    <cite className="not-italic text-sm font-semibold text-white/90 font-[family-name:var(--font-inter)]">
                      {testimonial.author}
                    </cite>
                    <p className="text-xs text-white/50 font-[family-name:var(--font-inter)]">
                      {testimonial.title}, {testimonial.company}
                    </p>
                  </div>
                </div>
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Dot indicators */}
          <div className="flex justify-center gap-2 mt-10">
            {testimonials.map((_, i) => (
              <button
                key={i}
                onClick={() => setCurrent(i)}
                className={cn(
                  "w-2 h-2 rounded-full transition-all duration-300",
                  i === current
                    ? "bg-white w-6"
                    : "bg-white/25 hover:bg-white/50"
                )}
                aria-label={`Go to testimonial ${i + 1}`}
              />
            ))}
          </div>
        </div>
        </FadeIn>
      </Container>
    </section>
  );
}
