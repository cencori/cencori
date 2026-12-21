import Image from "next/image";
import { type PaymentProviderId } from "./types";

export const PAYMENT_PROVIDERS: Array<{
  id: PaymentProviderId;
  name: string;
  description: string;
}> = [
  { id: "stripe", name: "Stripe", description: "Cards, wallets, and bank payments." },
  { id: "paystack", name: "Paystack", description: "Local payment methods for African markets." },
  { id: "flutterwave", name: "Flutterwave", description: "Regional and international payment rails." },
];

export function PaymentProviderMark({ provider }: { provider: PaymentProviderId }) {
  if (provider === "stripe") {
    return (
      <svg viewBox="0 0 24 24" className="size-4.5" fill="none" aria-hidden="true">
        <path d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.918 3.757 7.11c0 4.46 2.72 5.592 5.514 6.759 2.828 1.18 3.28 1.584 3.28 2.544 0 .951-.747 1.49-2.142 1.49-1.852 0-4.741-.936-6.628-2.187l-.894 5.572C4.45 22.41 7.326 24 11.342 24c2.627 0 4.768-.693 6.223-1.948 1.612-1.38 2.435-3.35 2.435-5.847 0-4.544-2.785-5.673-6.024-7.055z" fill="#635BFF" />
      </svg>
    );
  }

  if (provider === "paystack") {
    return (
      <svg viewBox="0 0 24 24" className="size-5" fill="none" aria-hidden="true">
        <path d="M4 5.5h16M4 9.5h16M4 13.5h11.5M4 17.5h8" stroke="#00C3F7" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    );
  }

  return <Image src="/logos/flutterwave.svg" alt="" width={22} height={18} className="h-5 w-auto" aria-hidden="true" />;
}
