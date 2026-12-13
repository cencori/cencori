import type { Metadata } from "next";
import { CostControlPage } from "@/components/cost-control-page/CostControlPage";

const title = "Cost Control | Spend limits for AI and agents";
const description =
  "Limits on every request, every customer, every project and your whole organization, checked before the money is spent, including mid-run for agents. Then bill each customer for what they used.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "https://cencori.com/infrastructure/cost-control" },
  openGraph: {
    title: "Cencori Cost Control",
    description,
    url: "https://cencori.com/infrastructure/cost-control",
    siteName: "Cencori",
    type: "website",
  },
  twitter: { card: "summary_large_image", title: "Cencori Cost Control", description },
};

export default function Page() {
  return <CostControlPage />;
}
