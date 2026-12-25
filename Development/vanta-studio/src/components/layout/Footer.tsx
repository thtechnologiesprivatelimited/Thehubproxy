import Link from "next/link";
import { Container } from "@/components/ui/Container";

const footerColumns = [
  {
    title: "Studio",
    links: [
      { label: "About", href: "#about" },
      { label: "Careers", href: "#" },
      { label: "Contact", href: "#contact" },
    ],
  },
  {
    title: "Services",
    links: [
      { label: "Product Design", href: "#services" },
      { label: "Web Development", href: "#services" },
      { label: "Mobile Apps", href: "#services" },
      { label: "Startup MVP", href: "#services" },
    ],
  },
  {
    title: "Resources",
    links: [
      { label: "Case Studies", href: "#work" },
      { label: "Process", href: "#process" },
      { label: "Collaborators", href: "#collaborators" },
    ],
  },
];

const socialLinks = [
  { label: "Instagram", href: "https://www.instagram.com/abhisheksingh.823" },
  { label: "LinkedIn", href: "https://www.linkedin.com/in/abhishek-singh-6b65b62b1" },
  { label: "Twitter", href: "https://x.com/Abhishe75461397" },
  { label: "WhatsApp", href: "https://wa.me/qr/TZBBXTJWXNC2C1" },
];

export function Footer() {
  return (
    <footer className="border-t border-white/10 min-h-screen flex flex-col justify-center">
      <Container>
        <div className="grid grid-cols-2 md:grid-cols-12 gap-10 py-16 md:py-20">
          {/* Brand column */}
          <div className="col-span-2 md:col-span-4">
            <Link
              href="/"
              className="text-xl font-[family-name:var(--font-sansita)] text-white tracking-tight"
            >
              Vanta Studio
            </Link>
            <p className="mt-4 text-sm text-white/40 leading-relaxed max-w-xs font-[family-name:var(--font-inter)]">
              We craft digital products that matter. Based in Jabalpur, India — building for everyone.
            </p>
            <div className="mt-4 space-y-2 text-sm text-white/40 font-[family-name:var(--font-inter)]">
              <a href="mailto:abhishek11singh2003@gmail.com" className="block hover:text-white transition-colors">
                abhishek11singh2003@gmail.com
              </a>
              <a href="tel:+918269950205" className="block hover:text-white transition-colors">
                +91 82699 50205
              </a>
            </div>
            <div className="mt-5 flex gap-4">
              {socialLinks.map((link) => (
                <a
                  key={link.label}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-medium text-white/40 hover:text-white transition-colors font-[family-name:var(--font-inter)]"
                >
                  {link.label}
                </a>
              ))}
            </div>
          </div>

          {/* Link columns */}
          {footerColumns.map((col) => (
            <div key={col.title} className="col-span-1 md:col-span-2">
              <h4 className="text-xs font-semibold uppercase tracking-[0.15em] text-white/30 mb-4 font-[family-name:var(--font-inter)]">
                {col.title}
              </h4>
              <ul className="space-y-3">
                {col.links.map((link) => (
                  <li key={link.label}>
                    <Link
                      href={link.href}
                      className="text-sm text-white/50 hover:text-white transition-colors font-[family-name:var(--font-inter)]"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {/* Bottom bar */}
        <div className="flex flex-col md:flex-row items-center justify-between gap-4 border-t border-white/10 py-6">
          <p className="text-xs text-white/25 font-[family-name:var(--font-inter)]">
            &copy; 2026 Vanta Studio. All rights reserved.
          </p>
          <div className="flex gap-6">
            <Link
              href="#"
              className="text-xs text-white/25 hover:text-white/50 transition-colors font-[family-name:var(--font-inter)]"
            >
              Privacy Policy
            </Link>
            <Link
              href="#"
              className="text-xs text-white/25 hover:text-white/50 transition-colors font-[family-name:var(--font-inter)]"
            >
              Terms of Service
            </Link>
          </div>
        </div>
      </Container>
    </footer>
  );
}
