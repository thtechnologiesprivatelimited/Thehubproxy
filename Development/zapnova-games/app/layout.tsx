import type { Metadata, Viewport } from "next";
import { Space_Grotesk, Inter, Orbitron } from "next/font/google";
import { Providers } from "@/components/providers/Providers";
import { brand } from "@/lib/site";
import "./globals.css";

const spaceGrotesk = Space_Grotesk({
  variable: "--font-space-grotesk",
  subsets: ["latin"],
  display: "swap",
});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const orbitron = Orbitron({
  variable: "--font-orbitron",
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  display: "swap",
});

const title = `${brand.game} · ${brand.tagline}`;
const description =
  "Nova Origin is a cinematic colony-builder from Zapnova Games. Land on an unknown world, raise a colony from the dust, and build humanity's next home.";

export const metadata: Metadata = {
  metadataBase: new URL("https://zapnova.games"),
  title: {
    default: title,
    template: `%s · ${brand.studio}`,
  },
  description,
  applicationName: brand.game,
  keywords: [
    "Nova Origin",
    "Zapnova Games",
    "colony builder",
    "sci-fi strategy",
    "space colonization game",
  ],
  openGraph: {
    title,
    description,
    siteName: brand.studio,
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
  },
};

export const viewport: Viewport = {
  themeColor: "#050505",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${spaceGrotesk.variable} ${inter.variable} ${orbitron.variable} antialiased`}
    >
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
