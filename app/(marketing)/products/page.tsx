import type { Metadata } from "next";
import { ProductsPage } from "@/components/products-page/ProductsPage";

// Unofficial: kept out of the nav, the sitemap and search results.
export const metadata: Metadata = {
  title: "Explore our offer",
  description: "Models, agents, memory, cost control and the tools to charge for what you build.",
  robots: { index: false, follow: false },
  // Unlisted, but a shared link still gets a card.
  openGraph: { title: "Explore our offer", siteName: "Cencori", url: "https://cencori.com/products", type: "website", images: ["/products/og"] },
  twitter: { card: "summary_large_image", title: "Explore our offer", images: ["/products/og"] },
};

export default function Page() {
  return <ProductsPage />;
}
