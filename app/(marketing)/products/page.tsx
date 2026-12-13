import type { Metadata } from "next";
import { ProductsPage } from "@/components/products-page/ProductsPage";

// Unofficial: kept out of the nav, the sitemap and search results.
export const metadata: Metadata = {
  title: "Everything Cencori does",
  description: "Models, agents, memory, cost control and the tools to charge for what you build.",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <ProductsPage />;
}
