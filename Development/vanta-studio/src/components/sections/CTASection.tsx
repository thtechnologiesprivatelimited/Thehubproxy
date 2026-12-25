"use client";

import { motion } from "motion/react";
import { Container } from "@/components/ui/Container";
import { TextReveal } from "@/components/animations/TextReveal";
import { MagneticButton } from "@/components/animations/MagneticButton";
import { FadeIn } from "@/components/animations/FadeIn";
import { EXPO_OUT } from "@/lib/animations";
import { useAnimationTrigger } from "@/hooks/useAnimationTrigger";

export function CTASection() {
  const animateState = useAnimationTrigger();

  return (
    <section id="contact" className="min-h-screen py-12 md:py-16 flex flex-col justify-center">
      <motion.div
        className="mx-6 md:mx-8 lg:mx-12 rounded-[2rem] bg-white/10 backdrop-blur-md py-24 md:py-32 relative overflow-hidden"
        variants={{
          hidden: { opacity: 0, scale: 0.92 },
          visible: { opacity: 1, scale: 1, transition: { duration: 0.8, ease: EXPO_OUT } },
        }}
        initial="hidden"
        animate={animateState}
      >
        {/* Background decorations */}
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute top-10 left-[15%] w-[300px] h-[300px] bg-white/5 rounded-full blur-[100px]" />
          <div className="absolute bottom-10 right-[15%] w-[250px] h-[250px] bg-white/5 rounded-full blur-[80px]" />
        </div>

        {/* Cloud shapes */}
        <div className="absolute top-8 left-[20%] opacity-20 pointer-events-none animate-drift">
          <div className="w-[100px] md:w-[180px] h-[30px] md:h-[50px] bg-white rounded-[25px] blur-[1px]" />
        </div>
        <div className="absolute bottom-12 right-[15%] opacity-15 pointer-events-none animate-drift-reverse">
          <div className="w-[80px] md:w-[140px] h-[25px] md:h-[40px] bg-white rounded-[20px] blur-[1px]" />
        </div>

        <Container className="relative z-10 text-center">
          <TextReveal
            text="Every great product has an origin story. This could be yours."
            as="h2"
            className="text-3xl sm:text-4xl md:text-5xl lg:text-6xl text-white leading-[1.1] tracking-tight"
          />
          <FadeIn delay={0.3}>
            <p className="mt-6 text-lg text-white/60 max-w-lg mx-auto font-[family-name:var(--font-inter)]">
              Tell us what you&apos;re building. We&apos;ll tell you honestly how we can help — and if we can&apos;t, we&apos;ll point you to someone who can.
            </p>
          </FadeIn>
          <FadeIn delay={0.5}>
            <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-4">
              <MagneticButton href="mailto:abhishek11singh2003@gmail.com">
                Let&apos;s Talk
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  className="ml-1"
                >
                  <path
                    d="M3 8h10m0 0L9 4m4 4L9 12"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </MagneticButton>
              <a
                href="https://wa.me/qr/TZBBXTJWXNC2C1"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-7 py-3.5 rounded-full bg-white/10 border border-white/20 text-white text-sm font-medium hover:bg-white/20 transition-colors font-[family-name:var(--font-inter)]"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                </svg>
                WhatsApp
              </a>
            </div>
          </FadeIn>

          {/* Contact details */}
          <FadeIn delay={0.6}>
            <div className="mt-8 md:mt-10 flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-6 text-sm text-white/50 font-[family-name:var(--font-inter)]">
              <a href="mailto:abhishek11singh2003@gmail.com" className="hover:text-white transition-colors flex items-center gap-2">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect width="20" height="16" x="2" y="4" rx="2" /><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                </svg>
                abhishek11singh2003@gmail.com
              </a>
              <span className="hidden sm:block text-white/20">|</span>
              <a href="tel:+918269950205" className="hover:text-white transition-colors flex items-center gap-2">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
                </svg>
                +91 82699 50205
              </a>
              <span className="hidden sm:block text-white/20">|</span>
              <span className="flex items-center gap-2">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" />
                </svg>
                Jabalpur, MP, India
              </span>
            </div>
          </FadeIn>

          <FadeIn delay={0.7}>
            <p className="mt-6 text-sm text-white/40 font-[family-name:var(--font-inter)]">
              No pitch decks. No commitment. Just a real conversation.
            </p>
          </FadeIn>
        </Container>
      </motion.div>
    </section>
  );
}
