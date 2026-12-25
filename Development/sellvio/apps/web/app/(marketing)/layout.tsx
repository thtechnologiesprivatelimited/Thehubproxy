import Link from "next/link";
import Image from "next/image";
import { PageLoader } from "@/components/page-loader";
import { ApiPrewarm } from "@/components/api-prewarm";

export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="marketing-dark min-h-screen bg-[#0a0a0f] text-[#f4f4f5]">
      <PageLoader />
      <ApiPrewarm />

      {/* Navbar */}
      <header className="fixed top-0 z-40 w-full border-b border-white/[0.06] bg-[#0a0a0f]/70 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 lg:px-8">
          <Link href="/">
            <Image
              src="/logo-white.svg"
              alt="Sellvio"
              width={130}
              height={30}
              priority
            />
          </Link>
          <nav className="hidden items-center gap-6 md:flex">
            <a
              href="#features"
              className="text-sm text-[#a1a1aa] transition-colors duration-150 hover:text-white"
            >
              Features
            </a>
            <a
              href="#compare"
              className="text-sm text-[#a1a1aa] transition-colors duration-150 hover:text-white"
            >
              Why Sellvio
            </a>
            <a
              href="#pricing"
              className="text-sm text-[#a1a1aa] transition-colors duration-150 hover:text-white"
            >
              Pricing
            </a>
            <a
              href="#channels"
              className="text-sm text-[#a1a1aa] transition-colors duration-150 hover:text-white"
            >
              Channels
            </a>
          </nav>
          <div className="flex items-center gap-3">
            <Link
              href="/login"
              className="text-sm font-medium text-[#a1a1aa] transition-colors duration-150 hover:text-white"
            >
              Sign in
            </Link>
            <Link
              href="/register"
              className="btn-skew flex h-8 items-center bg-[#6366f1] px-4 text-xs font-semibold tracking-wide text-white shadow-[0_0_20px_rgba(99,102,241,0.4)] transition-opacity duration-150 hover:opacity-90"
            >
              <span>Start Free</span>
            </Link>
          </div>
        </div>
      </header>

      {children}

      {/* Footer */}
      <footer className="border-t border-white/[0.06] bg-[#0d0d14]">
        <div className="mx-auto max-w-6xl px-4 py-10 lg:px-8">
          <div className="flex flex-col items-center gap-3 text-center">
            <Image src="/logo-white.svg" alt="Sellvio" width={110} height={26} />
            <p className="text-xs text-[#a1a1aa]">
              The smarter way to sell online. Manage Amazon, Flipkart, Shopify,
              ONDC from one dashboard.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-4">
              <Link href="/privacy" className="text-[11px] text-[#a1a1aa] hover:text-white">
                Privacy Policy
              </Link>
              <Link href="/terms" className="text-[11px] text-[#a1a1aa] hover:text-white">
                Terms
              </Link>
              <a
                href="mailto:support@forbedev.com"
                className="text-[11px] text-[#a1a1aa] hover:text-white"
              >
                support@forbedev.com
              </a>
            </div>
            <span className="text-[10px] text-[#63636b]">
              &copy; {new Date().getFullYear()} Sellvio. Operated by Abhishek
              Singh, India.
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
