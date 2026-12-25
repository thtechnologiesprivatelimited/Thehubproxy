import type { Metadata } from "next";
import Link from "next/link";
import {
  LayoutDashboard,
  RefreshCw,
  Truck,
  FileText,
  IndianRupee,
  Globe,
  Check,
  X,
  ArrowRight,
  ArrowDown,
  Zap,
  Shield,
  PhoneOff,
  ScanBarcode,
  Timer,
  AlertTriangle,
  Plug,
  Inbox,
  PackageCheck,
} from "lucide-react";
import { ScrollReveal, StaggerChildren } from "@/components/scroll-reveal";

export const metadata: Metadata = {
  title: "Sellvio — The smarter way to sell online",
  description:
    "Catch failed deliveries before they become returns. Plus one dashboard for Amazon, Flipkart, Meesho, Shopify and ONDC. Built for Indian sellers doing 100 to 15,000 orders a month. Free while in beta.",
};

/* ─── Hero mock data ─── */

const mockOrders = [
  { id: "#40217", channel: "Amazon", dot: "#ff9900", item: "Cotton Kurta Set (M)", amount: "₹1,249", pay: "COD", risk: "high", note: "Address not found · attempt 1 of 3" },
  { id: "#40216", channel: "Flipkart", dot: "#2874f0", item: "Steel Water Bottle 1L", amount: "₹499", pay: "Prepaid", risk: "medium", note: "Customer unavailable · attempt 1 of 3" },
  { id: "#40215", channel: "Meesho", dot: "#e91e63", item: "Kids Puzzle Board", amount: "₹349", pay: "COD", risk: null, note: "Out for delivery" },
  { id: "#40214", channel: "ONDC", dot: "#4d9cff", item: "Organic Honey 500g", amount: "₹425", pay: "Prepaid", risk: null, note: "In transit" },
] as const;

/* ─── The maths, the whole pitch in four numbers ─── */

const codMath: ReadonlyArray<{
  label: string;
  value: string;
  sub: string;
  danger?: boolean;
}> = [
  { label: "Orders a month", value: "1,000", sub: "a typical growing seller" },
  { label: "Fail on first attempt", value: "180", sub: "couriers miss on the first try" },
  { label: "Turn into returns", value: "130", sub: "because nobody acted in time" },
  { label: "Lost every month", value: "₹19,500", sub: "at ₹150 a return", danger: true },
];

/* ─── How it works ─── */

const steps = [
  {
    icon: Plug,
    step: "01",
    title: "Connect your channels",
    description:
      "Link Amazon, Flipkart, Meesho, Shopify and ONDC in minutes. No developer needed, no setup fee, no sales call.",
  },
  {
    icon: Inbox,
    step: "02",
    title: "Work from one inbox",
    description:
      "Every new order lands in one list on its own, whichever platform it came from, and stock stays aligned across channels so you stop overselling.",
  },
  {
    icon: PackageCheck,
    step: "03",
    title: "Ship and get paid",
    description:
      "Book across 25+ couriers, print labels in bulk, raise GST invoices, and get told the same day when a delivery fails so you can still save it.",
  },
] as const;

/* ─── Who it's for ─── */

const audiences = [
  {
    title: "Marketplace sellers",
    description:
      "You sell on two or more of Amazon, Flipkart and Meesho. Switching between seller panels eats your day, and stock mismatches eat your ratings.",
  },
  {
    title: "D2C brands going multichannel",
    description:
      "You run a Shopify store and marketplaces on the side. COD orders, failed deliveries and GST paperwork pile up faster than sales do.",
  },
  {
    title: "Sellers the big OMS players ignore",
    description:
      "You do 100 to 15,000 orders a month. Enterprise OMS pricing was never written for you. Ours is, and every price is on this page.",
  },
] as const;

/* ─── Feature data ─── */

const features = [
  {
    icon: AlertTriangle,
    title: "Failed delivery alerts",
    description:
      "We poll your courier accounts and raise the failure the same day, with the reason given. Fix the address or rebook before the parcel turns around.",
  },
  {
    icon: PhoneOff,
    title: "Repeat-RTO buyers",
    description:
      "Every COD order carries a score built from that buyer's history with you. The marketplace cannot see that this number burned you twice already.",
  },
  {
    icon: LayoutDashboard,
    title: "Multichannel orders",
    description:
      "Orders from every channel in one unified dashboard. No more tab-switching between five seller panels.",
  },
  {
    icon: RefreshCw,
    title: "Inventory that stays aligned",
    description:
      "Sell on one channel and your stock on the others follows, so you stop overselling and taking marketplace penalties for it.",
  },
  {
    icon: Truck,
    title: "Shipping via Shiprocket",
    description:
      "25+ couriers behind one integration. Compare rates, book pickups, print labels and manifests in bulk.",
  },
  {
    icon: FileText,
    title: "GST invoicing",
    description:
      "GST-compliant invoices with CGST, SGST and IGST plus HSN codes, generated automatically. Download or print in bulk.",
  },
  {
    icon: IndianRupee,
    title: "Payment reconciliation",
    description:
      "Track what each marketplace owes you, when COD remittance lands, and get discrepancies flagged automatically.",
  },
  {
    icon: Globe,
    title: "Native ONDC",
    description:
      "Sell on India's open commerce network and reach buyers on Paytm, Magicpin and every other ONDC buyer app.",
  },
] as const;

const indiaFeatures = [
  {
    icon: PhoneOff,
    title: "COD fraud detection",
    description: "Buyers who cancelled or sent parcels back before are flagged on their next COD order.",
  },
  {
    icon: AlertTriangle,
    title: "NDR management",
    description: "Courier failures raised the same day with the reason, so you can act inside the window.",
  },
  {
    icon: ScanBarcode,
    title: "SKU mapping",
    description: "One product, five different marketplace listings, a single stock count.",
  },
  {
    icon: Timer,
    title: "SLA countdown timers",
    description: "See exactly how long you have to ship each order before the marketplace penalises you.",
  },
] as const;

/* ─── Stats ─── */

const stats = [
  { value: "48h", label: "Window To Save It" },
  { value: "25+", label: "Courier Partners" },
  { value: "5", label: "Sales Channels" },
  { value: "₹0", label: "Setup Fee" },
] as const;

/* ─── Comparison data ─── */

const comparisons = [
  { feature: "Built for", sellvio: "100 to 15,000 orders/mo", unicommerce: "5,000 to 50 lakh orders/mo" },
  { feature: "See the price", sellvio: "Written above", unicommerce: "Request a demo" },
  { feature: "Start using it", sellvio: "Sign up, about 2 minutes", unicommerce: "Sales call first" },
  { feature: "COD risk scoring", sellvio: "Core feature, every plan", unicommerce: "Add-on inside the suite" },
  { feature: "NDR rescue", sellvio: "Core feature, every plan", unicommerce: "Add-on inside the suite" },
  { feature: "Price at ~1,000 orders", sellvio: "₹999/mo flat", unicommerce: "Not published" },
  { feature: "Setup fee", sellvio: "₹0", unicommerce: "Quoted per deal" },
  { feature: "Packing video evidence", sellvio: "Included", unicommerce: "Add-on" },
  { feature: "API access", sellvio: "Every plan", unicommerce: "Higher plans" },
  { feature: "Lock-in", sellvio: "None, cancel anytime", unicommerce: "Annual contracts" },
] as const;

/* ─── Pricing data ─── */

const plans = [
  {
    name: "Starter",
    price: "999",
    period: "/month",
    description: "For sellers finding their rhythm",
    features: [
      "750 orders/month",
      "All sales channels",
      "2 warehouses",
      "3 team members",
      "Priority email support",
    ],
    cta: "Start 14-day trial",
    highlighted: false,
  },
  {
    name: "Growth",
    price: "2,499",
    period: "/month",
    description: "For scaling operations",
    features: [
      "3,000 orders/month",
      "All sales channels",
      "5 warehouses",
      "5 team members",
      "Priority support",
    ],
    cta: "Start 14-day trial",
    highlighted: true,
  },
  {
    name: "Professional",
    price: "4,999",
    period: "/month",
    description: "For established operations",
    features: [
      "7,500 orders/month",
      "All sales channels",
      "8 warehouses",
      "10 team members",
      "Dedicated support",
    ],
    cta: "Start 14-day trial",
    highlighted: false,
  },
  {
    name: "Scale",
    price: "7,999",
    period: "/month",
    description: "For high-volume sellers",
    features: [
      "15,000 orders/month",
      "All sales channels",
      "15 warehouses",
      "15 team members",
      "Dedicated support",
      "Custom onboarding",
    ],
    cta: "Start 14-day trial",
    highlighted: false,
  },
] as const;

const allPlansInclude = [
  "ONDC selling",
  "COD fraud detection",
  "NDR management",
  "SKU mapping",
  "API access",
  "Unlimited SKUs",
  "Packing video evidence",
  "No setup fee",
  "Cancel anytime",
] as const;

/* ─── Channel data ─── */

const channels = [
  { name: "Shopify", icon: "/channels/shopify.svg" },
  { name: "Amazon", icon: "/channels/amazon.svg" },
  { name: "Flipkart", icon: "/channels/flipkart.svg" },
  { name: "Meesho", icon: "/channels/meesho.svg" },
  { name: "ONDC", icon: "/channels/ondc.svg" },
] as const;

/* ─── FAQ ─── */

const faqs = [
  {
    q: "How does Sellvio actually reduce my RTOs?",
    a: "Mostly by catching failed deliveries in time. A parcel does not turn around on the first missed attempt, it turns around after two or three, which leaves roughly two days to act. Sellvio polls your courier account and raises the failure the same day with the reason given, so you can correct the address or rebook while the parcel is still in the city. Separately, COD orders carry a risk score built from that buyer's history with you, which is something the marketplace cannot see when it runs its own checks.",
  },
  {
    q: "What does it cost during the beta?",
    a: "Nothing. While Sellvio is in beta, every feature is free and signups are instant. When we launch, you pick a plan and your data, channels and settings carry over as they are.",
  },
  {
    q: "How is this cheaper than Unicommerce?",
    a: "Most of them will not tell you without a call. Unicommerce and EasyEcom both quote per deal. Ginesys OMS does publish: ₹5,000 a month minimum plus ₹3.50 per order line item, so 5,000 orders lands near ₹17,500. Zoho Inventory publishes too, at ₹4,999 a month for 7,500 orders. Sellvio is ₹4,999 for the same 7,500, and every price is on this page without a sales call.",
  },
  {
    q: "Can I switch from Unicommerce or spreadsheets?",
    a: "Yes. Import your catalog by CSV, connect your channels, and you are running the same day. There is no contract on either side, so you can also leave anytime and take your data with you.",
  },
  {
    q: "Is my marketplace account data safe?",
    a: "Channel credentials are encrypted at rest, connections use each marketplace's official API, and we never see your marketplace password. You can disconnect a channel with one click.",
  },
] as const;

/* ─── Shared dark-surface classes ─── */

const glassCard =
  "rounded-2xl border border-white/[0.07] bg-white/[0.03] backdrop-blur-sm";

/* ─── Page ─── */

export default function HomePage() {
  return (
    <main className="overflow-hidden">
      {/* ────────────────── Hero ────────────────── */}
      <section className="relative flex min-h-[100dvh] flex-col items-center justify-center px-4 pt-20 text-center">
        {/* Background decorations */}
        <div className="absolute inset-0 -z-10" aria-hidden="true">
          <div className="absolute left-1/2 top-[-20%] h-[600px] w-[900px] -translate-x-1/2 rounded-full bg-[#6366f1]/[0.15] blur-[140px]" />
          <div className="absolute -left-40 top-1/2 h-[400px] w-[400px] rounded-full bg-[#8b5cf6]/[0.08] blur-[120px]" />
          <div className="absolute bottom-0 right-[-10%] h-[350px] w-[350px] rounded-full bg-[#6366f1]/[0.07] blur-[100px]" />
          <div
            className="absolute inset-0 opacity-[0.15]"
            style={{
              backgroundImage:
                "linear-gradient(rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px)",
              backgroundSize: "72px 72px",
              maskImage: "radial-gradient(ellipse 90% 70% at 50% 30%, black, transparent)",
            }}
          />
          <div className="absolute bottom-0 left-0 right-0 h-40 bg-gradient-to-t from-[#0a0a0f] to-transparent" />
        </div>

        <div className="hero-animate mx-auto max-w-4xl">
          {/* Badge */}
          <span className="mb-6 inline-flex items-center gap-1.5 rounded-full border border-[#6366f1]/30 bg-[#6366f1]/10 px-4 py-1.5 text-[11px] font-medium uppercase tracking-[0.15em] text-[#a5b4fc]">
            <Zap className="h-3 w-3" />
            Now in Beta — Free to start
          </span>

          {/* Headline */}
          <h1 className="text-4xl font-bold leading-[1.08] text-white sm:text-6xl lg:text-[62px]">
            A failed delivery is not
            <br />
            <span className="text-gradient-bright">a return. Not yet.</span>
          </h1>

          {/* Subtitle */}
          <p className="mx-auto mt-6 max-w-xl text-sm leading-relaxed text-[#a1a1aa] sm:text-base">
            You have about two days to fix the address or rebook before the parcel
            turns around. Sellvio watches your couriers and tells you the same day,
            while you can still save it. It also runs your Amazon, Flipkart, Meesho,
            Shopify and ONDC orders from one screen.
          </p>

          {/* CTA buttons */}
          <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
            <Link
              href="/register"
              className="btn-skew inline-flex h-12 items-center bg-[#6366f1] px-8 text-[13px] font-semibold uppercase tracking-[0.12em] text-white shadow-[0_0_32px_rgba(99,102,241,0.45)]"
            >
              <span className="flex items-center gap-2">
                Start Free
                <ArrowRight className="h-4 w-4" />
              </span>
            </Link>
            <a
              href="#compare"
              className="inline-flex h-12 items-center rounded-lg border border-white/15 px-8 text-[13px] font-medium uppercase tracking-[0.12em] text-[#e4e4e7] transition-colors hover:border-white/30 hover:bg-white/[0.04]"
            >
              Compare vs Unicommerce
            </a>
          </div>

          <p className="mt-5 flex items-center justify-center gap-1.5 text-xs text-[#71717a]">
            <Shield className="h-3 w-3" />
            No credit card required &middot; Free while we&rsquo;re in beta
          </p>

          {/* Product mock: unified order inbox */}
          <div className="relative mx-auto mt-12 max-w-2xl">
            <div className="absolute -inset-x-8 -top-8 bottom-0 -z-10 rounded-[32px] bg-[#6366f1]/[0.07] blur-2xl" />
            <div className="overflow-hidden rounded-2xl border border-white/[0.09] bg-[#101018]/90 text-left shadow-[0_0_0_1px_rgba(99,102,241,0.08),0_24px_80px_rgba(0,0,0,0.55)] backdrop-blur">
              <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.02] px-5 py-3">
                <span className="text-xs font-semibold text-[#e4e4e7]">Deliveries · needs attention</span>
                <span className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
                  Courier checked 4m ago
                </span>
              </div>
              {mockOrders.map((o, i) => (
                <div
                  key={o.id}
                  className={`flex items-center gap-3 px-5 py-3 ${i < mockOrders.length - 1 ? "border-b border-white/[0.04]" : ""} ${o.risk === "high" ? "bg-red-500/[0.07]" : ""}`}
                >
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: o.dot, boxShadow: `0 0 8px ${o.dot}66` }} />
                  <span className="hidden w-20 text-xs font-medium text-[#a1a1aa] sm:block">{o.channel}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-[#e4e4e7]">{o.item}</p>
                    <p className={`truncate text-[10px] ${o.risk === "high" ? "text-red-300/80" : "text-[#63636b]"}`}>{o.note}</p>
                  </div>
                  <span className="tabular-nums hidden text-xs font-semibold text-white sm:block">{o.amount}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      o.pay === "COD" ? "bg-amber-500/15 text-amber-300" : "bg-emerald-500/15 text-emerald-300"
                    }`}
                  >
                    {o.pay}
                  </span>
                  <span
                    className={`w-[68px] shrink-0 rounded-full px-2 py-0.5 text-center text-[10px] font-semibold ${
                      o.risk === "high"
                        ? "bg-red-500/20 text-red-300"
                        : o.risk === "medium"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-white/[0.06] text-[#63636b]"
                    }`}
                  >
                    {o.risk === "high" ? "Act today" : o.risk === "medium" ? "Act today" : "On track"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Scroll indicator */}
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2">
          <div className="animate-float-down">
            <ArrowDown className="h-5 w-5 text-white/25" />
          </div>
        </div>
      </section>

      {/* ────────────────── The COD maths ────────────────── */}
      <ScrollReveal>
        <section className="border-y border-white/[0.05] bg-white/[0.015] px-4 py-16 lg:py-20">
          <div className="mx-auto max-w-5xl">
            <div className="mx-auto mb-10 max-w-2xl text-center">
              <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
                The maths nobody shows you
              </p>
              <h2 className="text-2xl font-bold text-white lg:text-4xl">
                Most returns start as a missed doorbell
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
                The courier tries, nobody answers, and the clock starts. Two or
                three attempts later the parcel goes back, you pay freight both
                ways, and the stock sat blocked for a fortnight. Here is what
                that adds up to at a thousand orders a month.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {codMath.map((m, i) => (
                <div
                  key={m.label}
                  className={`relative rounded-2xl border p-5 text-center ${
                    m.danger
                      ? "border-red-500/30 bg-red-500/[0.07]"
                      : "border-white/[0.07] bg-white/[0.03]"
                  }`}
                >
                  {i > 0 && (
                    <span className="absolute -left-3 top-1/2 hidden -translate-y-1/2 text-lg text-white/20 lg:block">
                      →
                    </span>
                  )}
                  <p className="text-[10px] font-medium uppercase tracking-[0.15em] text-[#71717a]">
                    {m.label}
                  </p>
                  <p
                    className={`tabular-nums mt-2 text-3xl font-bold ${
                      m.danger ? "text-red-300" : "text-white"
                    }`}
                  >
                    {m.value}
                  </p>
                  <p className="mt-1 text-[11px] text-[#71717a]">{m.sub}</p>
                </div>
              ))}
            </div>

            <div className="mx-auto mt-8 max-w-2xl rounded-2xl border border-[#6366f1]/25 bg-[#6366f1]/[0.06] p-6 text-center">
              <p className="text-sm leading-relaxed text-[#e4e4e7]">
                Sellvio watches your courier accounts and raises a failed delivery
                the moment it happens, with the reason the courier gave. Wrong
                address, nobody home, refused at the door. You correct it or rebook
                while the parcel is still in the city, instead of finding out at
                the returns shelf three weeks later.
              </p>
              <p className="mt-4 text-sm font-semibold text-white">
                Save one return in five and that is ₹3,900 a month on a ₹999 plan.
              </p>
            </div>
          </div>
        </section>
      </ScrollReveal>

      {/* ────────────────── Trust: Channels + Stats ────────────────── */}
      <ScrollReveal>
        <section id="channels" className="border-y border-white/[0.05] bg-white/[0.015] px-4 py-14 text-center">
          <div className="mx-auto max-w-5xl">
            <p className="mb-8 text-[10px] font-medium uppercase tracking-[0.2em] text-[#71717a]">
              Sell everywhere from one place
            </p>
            <div className="flex flex-wrap items-center justify-center gap-8 sm:gap-12">
              {channels.map((ch) => (
                <div
                  key={ch.name}
                  className="flex flex-col items-center gap-2.5 transition-transform duration-200 hover:scale-110"
                >
                  <img
                    src={ch.icon}
                    alt={ch.name}
                    width={48}
                    height={48}
                    className="rounded-xl shadow-[0_4px_16px_rgba(0,0,0,0.5)]"
                  />
                  <span className="text-[11px] font-medium text-[#a1a1aa]">
                    {ch.name}
                  </span>
                </div>
              ))}
            </div>

            <div className="mx-auto mt-12 grid max-w-3xl grid-cols-2 gap-4 lg:grid-cols-4">
              {stats.map((stat) => (
                <div key={stat.label} className="text-center">
                  <div className="text-gradient-bright text-3xl font-bold tabular-nums lg:text-4xl">
                    {stat.value}
                  </div>
                  <div className="mt-1 text-[10px] font-medium uppercase tracking-[0.15em] text-[#71717a]">
                    {stat.label}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </ScrollReveal>

      {/* ────────────────── How it works ────────────────── */}
      <section className="mx-auto max-w-6xl px-4 py-16 lg:px-8 lg:py-24">
        <ScrollReveal>
          <div className="mx-auto mb-12 max-w-2xl text-center">
            <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
              How it works
            </p>
            <h2 className="text-2xl font-bold text-white lg:text-4xl">
              Five seller panels is not a workflow
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
              It&rsquo;s a part-time job. Here&rsquo;s what running your business
              on Sellvio looks like instead.
            </p>
          </div>
        </ScrollReveal>
        <StaggerChildren className="grid gap-5 md:grid-cols-3">
          {steps.map((s) => (
            <div key={s.step} className={`relative p-6 ${glassCard}`}>
              <span className="tabular-nums absolute right-5 top-5 text-3xl font-bold text-white/[0.06]">
                {s.step}
              </span>
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl border border-[#6366f1]/25 bg-[#6366f1]/15">
                <s.icon className="h-5 w-5 text-[#a5b4fc]" />
              </div>
              <h3 className="text-[15px] font-semibold text-white">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#a1a1aa]">
                {s.description}
              </p>
            </div>
          ))}
        </StaggerChildren>
      </section>

      {/* ────────────────── Who it's for ────────────────── */}
      <ScrollReveal>
        <section className="border-y border-white/[0.05] bg-white/[0.015] px-4 py-16 lg:py-20">
          <div className="mx-auto max-w-6xl lg:px-4">
            <div className="mx-auto mb-12 max-w-2xl text-center">
              <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
                Who it&rsquo;s for
              </p>
              <h2 className="text-2xl font-bold text-white lg:text-4xl">
                Built for sellers like you
              </h2>
            </div>
            <div className="grid gap-5 md:grid-cols-3">
              {audiences.map((a) => (
                <div key={a.title} className={`p-6 ${glassCard}`}>
                  <h3 className="text-[15px] font-semibold text-white">{a.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#a1a1aa]">
                    {a.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </ScrollReveal>

      {/* ────────────────── Features ────────────────── */}
      <section id="features" className="mx-auto max-w-6xl px-4 py-16 lg:px-8 lg:py-24">
        <ScrollReveal>
          <div className="mx-auto mb-12 max-w-2xl text-center">
            <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
              Features
            </p>
            <h2 className="text-2xl font-bold text-white lg:text-4xl">
              Everything Indian sellers need
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
              From orders to shipping to reconciliation, all in one platform.
            </p>
          </div>
        </ScrollReveal>
        <StaggerChildren className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f) => (
            <div
              key={f.title}
              className={`group p-6 transition-all duration-200 hover:-translate-y-1 hover:border-[#6366f1]/30 hover:bg-white/[0.05] hover:shadow-[0_8px_40px_rgba(99,102,241,0.15)] ${glassCard}`}
            >
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl border border-[#6366f1]/25 bg-[#6366f1]/15 transition-colors duration-200 group-hover:bg-[#6366f1]/25">
                <f.icon className="h-5 w-5 text-[#a5b4fc]" />
              </div>
              <h3 className="text-[15px] font-semibold text-white">
                {f.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[#a1a1aa]">
                {f.description}
              </p>
            </div>
          ))}
        </StaggerChildren>

        {/* India-critical strip */}
        <ScrollReveal>
          <div className="mt-12 rounded-2xl border border-[#6366f1]/25 bg-[#6366f1]/[0.06] p-6 lg:p-8">
            <p className="mb-5 text-center text-[11px] font-semibold uppercase tracking-[0.2em] text-[#a5b4fc]">
              Made for how India actually sells
            </p>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {indiaFeatures.map((f) => (
                <div key={f.title} className="flex flex-col items-center text-center">
                  <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.05]">
                    <f.icon className="h-[18px] w-[18px] text-[#a5b4fc]" />
                  </div>
                  <h3 className="text-sm font-semibold text-white">{f.title}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#a1a1aa]">
                    {f.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </ScrollReveal>
      </section>

      {/* ────────────────── Comparison ────────────────── */}
      <section id="compare" className="border-t border-white/[0.05] bg-white/[0.015] px-4 py-16 lg:py-24">
        <div className="mx-auto max-w-6xl lg:px-4">
          <ScrollReveal>
            <div className="mx-auto mb-12 max-w-2xl text-center">
              <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
                Sellvio vs Unicommerce
              </p>
              <h2 className="text-2xl font-bold text-white lg:text-4xl">
                We start where they stop.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
                Unicommerce is a serious platform. It is also built for companies
                doing 5,000 to 50 lakh orders a month, its COD and RTO tools are
                an add-on inside that suite, and you need a sales call to find
                out what any of it costs. Sellvio is built for the seller doing
                100 to 5,000. COD losses are the main feature here, not an
                upsell. The price is ₹999 and it is written above.
              </p>
            </div>
          </ScrollReveal>
          <ScrollReveal>
            <div className="mx-auto max-w-3xl overflow-hidden rounded-2xl border border-white/[0.08] bg-[#101018]/80 shadow-[0_16px_60px_rgba(0,0,0,0.4)]">
              <div className="grid grid-cols-3 border-b border-white/[0.08] bg-white/[0.03] px-5 py-4 text-[11px] font-bold uppercase tracking-[0.12em] sm:px-8">
                <span className="text-[#71717a]">Feature</span>
                <span className="text-center text-[#a5b4fc]">Sellvio</span>
                <span className="text-center text-[#71717a]">Unicommerce</span>
              </div>
              {comparisons.map((row, i) => (
                <div
                  key={row.feature}
                  className={`grid grid-cols-3 items-center gap-2 px-5 py-3.5 text-sm sm:px-8 ${
                    i < comparisons.length - 1 ? "border-b border-white/[0.04]" : ""
                  }`}
                >
                  <span className="text-[13px] font-semibold text-[#e4e4e7]">
                    {row.feature}
                  </span>
                  <span className="flex items-center justify-center gap-1.5 text-center">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15">
                      <Check className="h-3 w-3 text-emerald-400" />
                    </span>
                    <span className="tabular-nums text-[13px] font-medium text-white">
                      {row.sellvio}
                    </span>
                  </span>
                  <span className="flex items-center justify-center gap-1.5 text-center">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-red-500/15">
                      <X className="h-3 w-3 text-red-400/80" />
                    </span>
                    <span className="tabular-nums text-[13px] text-[#71717a]">
                      {row.unicommerce}
                    </span>
                  </span>
                </div>
              ))}
            </div>
            <p className="mx-auto mt-4 max-w-3xl text-center text-[11px] text-[#52525b]">
              Volume range and plan structure as stated on unicommerce.com. Their
              pricing is not published, so the ₹3,500 figure is the widely
              reported ₹3/order rate applied to 1,000 orders. Compare for
              yourself before you decide.
            </p>
          </ScrollReveal>
        </div>
      </section>

      {/* ────────────────── Pricing ────────────────── */}
      <section id="pricing" className="relative px-4 py-16 lg:py-24">
        <div className="absolute inset-0 -z-10" aria-hidden="true">
          <div className="absolute bottom-0 left-1/2 h-[400px] w-[700px] -translate-x-1/2 rounded-full bg-[#6366f1]/[0.08] blur-[120px]" />
        </div>
        <ScrollReveal>
          <div className="mx-auto mb-12 max-w-2xl text-center">
            <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
              Pricing
            </p>
            <h2 className="text-2xl font-bold text-white lg:text-4xl">
              Flat prices, published here
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
              Free while we&rsquo;re in beta. At launch, every plan starts with a
              14-day trial, no card needed. Pay yearly and get 2 months free.
              No setup charges, no lock-in, no sales call to see a number.
            </p>
          </div>
        </ScrollReveal>
        <StaggerChildren className="mx-auto grid max-w-4xl gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {plans.map((plan) => (
            <div
              key={plan.name}
              className={`relative flex flex-col rounded-2xl border p-6 transition-all duration-200 hover:-translate-y-1 ${
                plan.highlighted
                  ? "border-[#6366f1]/50 bg-[#6366f1]/[0.08] shadow-[0_0_50px_rgba(99,102,241,0.2)]"
                  : "border-white/[0.07] bg-white/[0.03] hover:border-white/[0.14]"
              }`}
            >
              {plan.highlighted && (
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-[#6366f1] px-4 py-1 text-[10px] font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(99,102,241,0.5)]">
                  Most Popular
                </span>
              )}
              <div className="mb-4">
                <h3 className="text-base font-bold text-white">
                  {plan.name}
                </h3>
                <p className="mt-0.5 text-xs text-[#a1a1aa]">
                  {plan.description}
                </p>
              </div>
              <div className="mb-5">
                <span className="tabular-nums text-3xl font-bold tracking-tight text-white">
                  &#8377;{plan.price}
                </span>
                <span className="text-sm text-[#a1a1aa]">
                  {plan.period}
                </span>
              </div>
              <ul className="mb-6 flex flex-1 flex-col gap-2.5">
                {plan.features.map((f) => (
                  <li
                    key={f}
                    className="flex items-start gap-2 text-sm text-[#a1a1aa]"
                  >
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    {f}
                  </li>
                ))}
              </ul>
              <Link
                href="/register"
                className={`flex h-10 items-center justify-center rounded-lg text-sm font-semibold transition-colors duration-150 ${
                  plan.highlighted
                    ? "bg-[#6366f1] text-white shadow-[0_0_24px_rgba(99,102,241,0.4)] hover:bg-[#5457e5]"
                    : "border border-white/[0.12] text-[#e4e4e7] hover:border-[#6366f1]/50 hover:bg-[#6366f1]/10"
                }`}
              >
                {plan.cta}
              </Link>
            </div>
          ))}
        </StaggerChildren>

        {/* All plans include */}
        <ScrollReveal>
          <div className={`mx-auto mt-10 max-w-4xl px-6 py-5 ${glassCard}`}>
            <p className="mb-3 text-center text-[10px] font-semibold uppercase tracking-[0.2em] text-[#71717a]">
              Every plan includes
            </p>
            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
              {allPlansInclude.map((item) => (
                <span
                  key={item}
                  className="flex items-center gap-1.5 text-xs font-medium text-[#d4d4d8]"
                >
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  {item}
                </span>
              ))}
            </div>
          </div>
        </ScrollReveal>
      </section>

      {/* ────────────────── FAQ ────────────────── */}
      <ScrollReveal>
        <section className="border-t border-white/[0.05] bg-white/[0.015] px-4 py-16 lg:py-24">
          <div className="mx-auto max-w-2xl">
            <div className="mb-10 text-center">
              <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
                FAQ
              </p>
              <h2 className="text-2xl font-bold text-white lg:text-4xl">
                Fair questions
              </h2>
            </div>
            <div className="flex flex-col gap-3">
              {faqs.map((f) => (
                <details
                  key={f.q}
                  className="group rounded-xl border border-white/[0.07] bg-white/[0.03] px-5 py-4 open:border-[#6366f1]/30 open:bg-[#6366f1]/[0.05]"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-white [&::-webkit-details-marker]:hidden">
                    {f.q}
                    <ArrowDown className="h-4 w-4 shrink-0 text-[#71717a] transition-transform duration-200 group-open:rotate-180" />
                  </summary>
                  <p className="mt-3 text-sm leading-relaxed text-[#a1a1aa]">
                    {f.a}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </ScrollReveal>

      {/* ────────────────── Final CTA ────────────────── */}
      <ScrollReveal>
        <section className="px-4 py-20 lg:py-28">
          <div className="relative mx-auto max-w-4xl overflow-hidden rounded-[28px] border border-[#6366f1]/30 bg-gradient-to-b from-[#1a1a2e] to-[#12121c] px-6 py-16 text-center shadow-[0_0_80px_rgba(99,102,241,0.15)] lg:py-20">
            <div className="absolute inset-0 -z-0" aria-hidden="true">
              <div className="absolute left-1/2 top-[-40%] h-[300px] w-[500px] -translate-x-1/2 rounded-full bg-[#6366f1]/25 blur-[100px]" />
            </div>
            <div className="relative mx-auto max-w-2xl">
              <h2 className="text-3xl font-bold text-white lg:text-5xl">
                Be one of the first sellers on Sellvio
              </h2>
              <p className="mx-auto mt-4 max-w-lg text-base leading-relaxed text-[#a1a1aa]">
                We&rsquo;re in beta. Early sellers get everything free while we
                build, direct access to the team, and features built on request.
              </p>
              <div className="mt-8">
                <Link
                  href="/register"
                  className="btn-skew inline-flex h-13 items-center bg-white px-10 text-[14px] font-bold uppercase tracking-[0.12em] text-[#12121c] shadow-[0_0_40px_rgba(255,255,255,0.15)] transition-transform duration-150 hover:-translate-y-0.5"
                >
                  <span className="flex items-center gap-2">
                    Start Free Today
                    <ArrowRight className="h-4 w-4" />
                  </span>
                </Link>
              </div>
              <p className="mt-5 flex items-center justify-center gap-1.5 text-xs text-[#71717a]">
                <Shield className="h-3 w-3" />
                No credit card required &middot; Free while we&rsquo;re in beta
              </p>
            </div>
          </div>
        </section>
      </ScrollReveal>
    </main>
  );
}
