import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Terms of Service — Sellvio",
  description:
    "The terms you agree to when you use Sellvio to manage your online orders.",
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

export default function TermsPage() {
  return (
    <main className="px-4 pb-24 pt-28">
      <div className="mx-auto max-w-3xl">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#818cf8]">
          Legal
        </p>
        <h1 className="mt-3 text-3xl font-bold text-white lg:text-4xl">
          Terms of Service
        </h1>
        <p className="mt-3 text-sm text-[#71717a]">Last updated {UPDATED}</p>

        <div className="mt-8 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-6">
          <p className="text-sm leading-relaxed text-[#e4e4e7]">
            Sellvio is order management software for online sellers, operated as
            a sole proprietorship by Abhishek Singh, an independent software
            developer based in India. By creating an account you agree to what
            follows. It is written to be read, not to be survived.
          </p>
        </div>

        <Section title="What Sellvio does">
          <p>
            Sellvio brings your orders from Amazon, Flipkart, Meesho, Shopify,
            WooCommerce and ONDC into one dashboard. It keeps stock levels
            aligned across those channels, books shipments through the courier
            account you connect, generates GST invoices, detects failed
            deliveries, and scores cash on delivery orders for risk using your
            own order history.
          </p>
          <p>
            Sellvio is a tool you operate. It does not sell on your behalf,
            negotiate with marketplaces, or take fulfilment decisions for you.
          </p>
        </Section>

        <Section title="Your account">
          <p>
            You need an account to use Sellvio, and the details you give us have
            to be accurate. You are responsible for what happens under your
            account, including anything your team members do, so keep your
            password to yourself and tell us quickly if you think someone else
            has it.
          </p>
          <p>
            You must be old enough to enter a contract under Indian law, and you
            must be authorised to act for the business you are registering.
          </p>
        </Section>

        <Section title="Your data stays yours">
          <p>
            Your orders, products, customers and settlement records belong to
            you. We process them to run the service for you and for nothing
            else. We do not sell them, we do not use them to build profiles
            across sellers, and we do not train anything on them.
          </p>
          <p>
            You can export your orders and products as CSV whenever you want,
            and you can ask us to delete your account and its data. Deletion is
            done within 30 days, except where a law requires us to keep records
            for longer. How we handle buyer information is set out in our{" "}
            <a
              href="/privacy"
              className="font-semibold text-[#a5b4fc] hover:underline"
            >
              Privacy Policy
            </a>
            .
          </p>
        </Section>

        <Section title="Connected accounts">
          <p>
            Sellvio works by connecting to accounts you already hold: your
            marketplace seller accounts, your courier account, your cloud
            storage. When you connect one, you confirm you have the right to do
            so, and you remain bound by that provider&rsquo;s own terms.
          </p>
          <p>
            We ask each provider for the narrowest access the feature needs. For
            cloud storage that means access only to files Sellvio itself
            creates, never the rest of your drive.
          </p>
          <p>
            You can disconnect any account at any time. Doing so stops Sellvio
            retrieving further data from it and does not delete anything already
            stored in that account.
          </p>
        </Section>

        <Section title="What we can and cannot tell you">
          <p>
            Sellvio flags things worth your attention. It reports discrepancies
            between what a marketplace owed you and what it paid, it warns when
            a delivery has failed and time is running out, and it scores cash on
            delivery orders for risk. All of this is informational.
          </p>
          <p>
            <strong className="text-white">
              It is not financial, legal or tax advice, and it is not a
              guarantee.
            </strong>{" "}
            A discrepancy Sellvio finds may turn out to be legitimate, and one
            it misses may be real. Before you raise a claim or write off an
            amount, check it against the marketplace&rsquo;s own settlement
            statement. Reconciliation is a starting point for a conversation
            with your marketplace, not a verdict.
          </p>
          <p>
            Risk scores describe patterns in your own order history. They are
            not a judgement about any person, and what you do about a flagged
            order is entirely your decision.
          </p>
        </Section>

        <Section title="Packing videos">
          <p>
            If you record packing videos, they are uploaded from your device
            straight to the cloud storage account you connected. We store a link
            and some details about the recording. We never hold the video
            itself.
          </p>
          <p>
            Videos you have not marked as evidence are deleted once the
            marketplace claim window closes, so your storage does not fill up
            with footage nobody needs. Videos you keep are retained until you
            release them. Because the files live in your account, you can also
            delete them yourself at any time, and disconnecting your storage
            never removes them.
          </p>
          <p>
            You are responsible for how you record. Tell the people doing the
            packing, and do not capture anything you would not want kept.
          </p>
        </Section>

        <Section title="Fair use">
          <p>Do not use Sellvio to:</p>
          <p>
            break the law or a marketplace&rsquo;s rules; access another
            seller&rsquo;s data; probe, scrape or overload the service; resell
            access without our agreement; or upload anything harmful.
          </p>
          <p>
            We may apply reasonable limits on volume so that one account cannot
            degrade the service for everybody else.
          </p>
        </Section>

        <Section title="Beta, plans and payment">
          <p>
            Sellvio is in beta. It is free during this period, features may
            change or be withdrawn, and things may occasionally break. We will
            give you reasonable notice before introducing charges, and you will
            never be billed without agreeing to a plan first.
          </p>
          <p>
            Payments are arranged directly with us. Sellvio is not a payment
            processor and does not hold your money or your buyers&rsquo; money at
            any point.
          </p>
        </Section>

        <Section title="Availability">
          <p>
            We work to keep Sellvio running, but we do not promise it will be
            available without interruption. There is no uptime guarantee during
            beta. We may take the service down for maintenance, and we may
            change how features work as the product develops.
          </p>
          <p>
            Sellvio depends on services we do not control, including
            marketplaces, couriers, payment providers and cloud storage. When
            one of them is down, slow or changes its interface, parts of Sellvio
            will be affected. We are not responsible for their acts or
            omissions, and connecting them does not make us party to your
            relationship with them.
          </p>
        </Section>

        <Section title="Liability">
          <p>
            Sellvio is provided as it is. To the extent the law allows, we
            exclude implied warranties, and we are not liable for lost profits,
            lost sales, lost data, or indirect or consequential loss.
          </p>
          <p>
            Where we are found liable, our total liability is limited to the
            amount you paid us in the twelve months before the claim, or five
            thousand rupees if you paid us nothing. Nothing here limits
            liability that cannot lawfully be limited.
          </p>
        </Section>

        <Section title="Ending the agreement">
          <p>
            You can stop using Sellvio and close your account whenever you like.
          </p>
          <p>
            We may suspend or close an account that breaks these terms, puts the
            service or other sellers at risk, or is used for something unlawful.
            Where circumstances allow we will warn you first and give you a
            chance to put it right, and you will have a reasonable opportunity
            to export your data.
          </p>
        </Section>

        <Section title="Changes to these terms">
          <p>
            As the product changes these terms will too. When a change
            materially affects you we will tell you before it takes effect. If
            you keep using Sellvio afterwards, that is your acceptance. If you
            would rather not, close your account.
          </p>
        </Section>

        <Section title="Governing law">
          <p>
            These terms are governed by the laws of India, and the courts of
            India have exclusive jurisdiction over any dispute arising from
            them.
          </p>
        </Section>

        <Section title="Contact">
          <p>
            Abhishek Singh, India. Write to{" "}
            <a
              href="mailto:support@forbedev.com"
              className="font-semibold text-[#a5b4fc] hover:underline"
            >
              support@forbedev.com
            </a>{" "}
            with any question about these terms, or to{" "}
            <a
              href="mailto:privacy@forbedev.com"
              className="font-semibold text-[#a5b4fc] hover:underline"
            >
              privacy@forbedev.com
            </a>{" "}
            about your data.
          </p>
        </Section>

        <p className="mt-12 text-xs text-[#52525b]">
          The date at the top shows when these terms were last revised.
        </p>
      </div>
    </main>
  );
}
