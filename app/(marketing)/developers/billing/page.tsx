import type { Metadata } from "next";
import { BillingPage } from "@/components/billing-page/BillingPage";

const title = "Billing | Charge your customers for the AI they use";
const description =
  "Set the price, the limits and the currency, in dollars or naira. Cencori meters every call, agent run and tool call, and sends invoices your customers pay straight into your Stripe, Paystack or Flutterwave account.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "https://cencori.com/developers/billing" },
  openGraph: {
    title: "Cencori Billing",
    description,
    url: "https://cencori.com/developers/billing",
    siteName: "Cencori",
    type: "website",
    images: ["/developers/billing/og"],
  },
  twitter: { card: "summary_large_image", title: "Cencori Billing", description, images: ["/developers/billing/og"] },
};

export default function Page() {
  return <BillingPage />;
}
