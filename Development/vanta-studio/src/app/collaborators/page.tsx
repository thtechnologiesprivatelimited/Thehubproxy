import type { Metadata } from "next";
import { Navbar } from "@/components/layout/Navbar";
import { Footer } from "@/components/layout/Footer";
import { Container } from "@/components/ui/Container";
import { CollaboratorGrid } from "@/components/collaborators/CollaboratorGrid";
import { FadeIn } from "@/components/animations/FadeIn";

export const metadata: Metadata = {
  title: "Collaborators — Vanta Studio",
  description:
    "Meet our curated network of world-class designers, engineers, strategists, and creative partners.",
};

export default function CollaboratorsPage() {
  return (
    <>
      <Navbar />
      <main>
        {/* Page hero */}
        <section className="pt-32 pb-12 md:pt-40 md:pb-16">
          <Container>
            <FadeIn>
              <p className="mb-4 text-xs font-medium uppercase tracking-[0.2em] text-sky-500 font-[family-name:var(--font-inter)]">
                Our Network
              </p>
              <h1 className="text-4xl md:text-5xl lg:text-6xl font-[family-name:var(--font-sansita)] text-vanta-950 leading-[1.1] tracking-tight max-w-3xl">
                Collaborators
              </h1>
              <p className="mt-5 max-w-2xl text-lg text-vanta-500 leading-relaxed font-[family-name:var(--font-inter)]">
                Great work rarely happens in isolation. We partner with a global network
                of talented designers, engineers, and strategists to deliver exceptional results.
              </p>
            </FadeIn>
          </Container>
        </section>

        {/* Grid section */}
        <section className="pb-24 md:pb-32">
          <Container>
            <CollaboratorGrid />
          </Container>
        </section>
      </main>
      <Footer />
    </>
  );
}
