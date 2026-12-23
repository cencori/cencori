import type { Metadata, Viewport } from "next";
import { TensorDownload } from "./TensorDownload";

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

export const metadata: Metadata = {
  title: { absolute: "Download Tensor | Cencori" },
  description: "Download Tensor for macOS or Windows: early access to Cencori's agentic development environment.",
  alternates: { canonical: "https://cencori.com/tensor/download" },
  // Early access: shared by link, not listed.
  robots: { index: false, follow: false },
  openGraph: {
    title: "Download Tensor",
    description: "Early access to Cencori's agentic development environment, for macOS and Windows.",
    url: "https://cencori.com/tensor/download",
    images: [{ url: "/tensor/share-image.png", width: 2400, height: 1260, alt: "Tensor" }],
  },
};

export default function TensorDownloadPage() {
  return <TensorDownload />;
}
