import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy — Sellvio",
  description:
    "How Sellvio collects, stores, protects and deletes seller and buyer data.",
};

const UPDATED = "20 August 2026";

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-10">
      <h2 className="text-lg font-bold text-white">{title}</h2>
      <div className="mt-3 flex flex-col gap-3 text-sm leading-relaxed text-[#a1a1aa]">
        {children}
      </div>
    </section>
  );
}

export default function PrivacyPage() {
  return (
    <main className="px-4 pb-24 pt-28">
      <div className="mx-auto max-w-3xl">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
          Legal
        </p>
        <h1 className="mt-3 text-3xl font-bold text-white lg:text-4xl">
          Privacy Policy
        </h1>
        <p className="mt-3 text-sm text-[#71717a]">Last updated {UPDATED}</p>

        <div className="mt-8 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-6">
          <p className="text-sm leading-relaxed text-[#e4e4e7]">
            Sellvio is order management software for online sellers. It is
            operated as a sole proprietorship by Abhishek Singh, an independent
            software developer based in India. We process data on behalf of the
            seller who uses our service, and we do not sell data to anyone.
          </p>
        </div>

        <Section title="What we collect">
          <p>
            <strong className="text-white">Seller account data.</strong> Name,
            email address, phone number, business name, GST number and PAN where
            you provide them, and your billing plan.
          </p>
          <p>
            <strong className="text-white">Marketplace and store data.</strong>{" "}
            When you connect a sales channel, we retrieve your orders, products,
            inventory levels and shipment records from that channel.
          </p>
          <p>
            <strong className="text-white">Buyer information inside your
            orders.</strong> This includes buyer name, delivery address, phone
            number, email address and order contents. We receive this because it
            is required to fulfil and deliver the order. We act as a processor of
            this data on your behalf.
          </p>
          <p>
            <strong className="text-white">Channel credentials.</strong> API keys
            and tokens you supply to connect a channel or courier account.
          </p>
        </Section>

        <Section title="How we use it">
          <p>
            To show your orders in one place, keep inventory aligned across your
            channels, book and track shipments through your courier account,
            generate GST invoices, detect failed deliveries, and score cash on
            delivery orders for risk using your own order history.
          </p>
          <p>
            We do not use buyer information for marketing, we do not build
            profiles across different sellers, and we do not sell or rent data.
          </p>
        </Section>

        <Section title="How we protect it">
          <p>
            Channel credentials are encrypted at rest using AES-256 before they
            are written to the database. Data in transit is protected with TLS.
            Databases are not publicly exposed and access is restricted to the
            application and to named administrators.
          </p>
          <p>
            Each seller&rsquo;s data is isolated by tenant, and every request is
            scoped to the authenticated seller&rsquo;s account.
          </p>
          <p>
            Administrative access is limited to the people who operate Sellvio.
            Where a Sellvio administrator views a seller&rsquo;s account for
            support, that access is recorded in an audit log.
          </p>
        </Section>

        <Section title="Who we share it with">
          <p>
            <strong className="text-white">Your courier or shipping
            aggregator</strong>, so a shipment can be booked and tracked. This
            uses the account you connected.
          </p>
          <p>
            <strong className="text-white">Infrastructure providers</strong> who
            host the service on our behalf, including our cloud hosting and
            database providers. They process data under contract and may not use
            it for their own purposes.
          </p>
          <p>We do not share buyer data with any other third party.</p>
        </Section>

        <Section title="How long we keep it">
          <p>
            Seller account data is retained while your account is active. Order
            and buyer data is retained for as long as you need it for order
            management, tax and accounting obligations under Indian law.
          </p>
          <p>
            Where a marketplace requires shorter retention of buyer personal
            information under its own data protection terms, we honour that
            requirement for data received from that marketplace.
          </p>
          <p>
            When you close your account we delete your data within 30 days,
            except where we are required to retain records by law.
          </p>
        </Section>

        <Section title="Your choices">
          <p>
            You can disconnect any channel at any time, which stops further data
            retrieval from it. You can export your orders and products as CSV.
            You can request deletion of your account and data by writing to us.
          </p>
        </Section>

        <Section title="Breach notification">
          <p>
            If we become aware of a security incident affecting your data, we
            will notify you without undue delay, and we will notify affected
            marketplaces within the time they require.
          </p>
        </Section>

        <Section title="Contact">
          <p>
            Abhishek Singh, India. Write to{" "}
            <a
              href="mailto:privacy@forbedev.com"
              className="font-semibold text-[#a5b4fc] hover:underline"
            >
              privacy@forbedev.com
            </a>{" "}
            for any privacy question, data request or security report.
          </p>
        </Section>

        <p className="mt-12 text-xs text-[#52525b]">
          We may update this policy as the service changes. The date at the top
          shows when it was last revised.
        </p>
      </div>
    </main>
  );
}
