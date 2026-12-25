import type { Metadata } from "next";
import { Sansita, Inter } from "next/font/google";
import "./globals.css";

const sansita = Sansita({
  weight: ["400", "700", "800", "900"],
  style: ["normal", "italic"],
  subsets: ["latin"],
  variable: "--font-sansita",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://vantastudio.com"),
  title: {
    default: "Vanta Studio — Digital Product Development Agency",
    template: "%s — Vanta Studio",
  },
  description:
    "We craft digital products that matter. Web apps, SaaS platforms, mobile apps, and startup MVPs built with precision and care.",
  robots: { index: true, follow: true },
  openGraph: {
    title: "Vanta Studio — Digital Product Development Agency",
    description:
      "We craft digital products that matter. Web apps, SaaS platforms, mobile apps, and startup MVPs built with precision and care.",
    type: "website",
    siteName: "Vanta Studio",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${sansita.variable} ${inter.variable}`}>
      <body className="antialiased">{children}</body>
    </html>
  );
}
