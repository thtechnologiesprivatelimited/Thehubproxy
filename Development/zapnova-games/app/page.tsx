import { Navbar } from "@/components/layout/Navbar";
import { Footer } from "@/components/layout/Footer";
import { Marquee } from "@/components/ui/Marquee";
import { Hero } from "@/components/sections/Hero";
import { ChapterNewWorld } from "@/components/sections/ChapterNewWorld";
import { ChapterBuildColony } from "@/components/sections/ChapterBuildColony";
import { ChapterExplore } from "@/components/sections/ChapterExplore";
import { ChapterAutomation } from "@/components/sections/ChapterAutomation";
import { ChapterExpand } from "@/components/sections/ChapterExpand";
import { Features } from "@/components/sections/Features";
import { Roadmap } from "@/components/sections/Roadmap";
import { ClosingCTA } from "@/components/sections/ClosingCTA";

export default function Home() {
  return (
    <>
      <Navbar />
      <main>
        <Hero />
        <Marquee
          items={[
            "Wishlist Now",
            "Early Access 2026",
            "Build Humanity's Next Home",
            "Nova Origin",
          ]}
        />
        <ChapterNewWorld />
        <ChapterBuildColony />
        <ChapterExplore />
        <ChapterAutomation />
        <ChapterExpand />
        <Features />
        <Roadmap />
        <Marquee
          items={[
            "Join the Colony",
            "Solo & Co-op",
            "Terraform Together",
            "Nova Origin",
          ]}
          duration={32}
        />
        <ClosingCTA />
      </main>
      <Footer />
    </>
  );
}
