import styles from "./AgentsIntegrations.module.css";
import { Cross, OUTER_CROSSES } from "./iso";

/* The apps agents connect to: channels, payments, commerce, work and customer tools,
   from the integrations catalog (Composio, plus Nango for the few it lacks). Logos are
   each brand's own favicon, loaded the same way the console's app tiles load them. */

/** The catalog's size, rounded down so it stays true as apps come and go (1,995 apps, 97,441 tools on 2026-12-02). */
const STATS = [
  { value: "1,900+", label: "Apps & MCPs" },
  { value: "90,000+", label: "Tools" },
];

/** Google's own product icons: their favicons all come back as the plain Google "G". */
const GOOGLE_PRODUCT = (product: string) =>
  `https://www.gstatic.com/images/branding/product/2x/${product}_2020q4_48dp.png`;

const INTEGRATIONS: { name: string; domain: string; src?: string }[] = [
  { name: "WhatsApp", domain: "whatsapp.com" },
  { name: "Instagram", domain: "instagram.com" },
  { name: "Messenger", domain: "messenger.com" },
  { name: "Telegram", domain: "telegram.org" },
  { name: "Slack", domain: "slack.com" },
  { name: "Gmail", domain: "mail.google.com", src: GOOGLE_PRODUCT("gmail") },
  { name: "Google Calendar", domain: "calendar.google.com", src: GOOGLE_PRODUCT("calendar") },
  { name: "Google Sheets", domain: "sheets.google.com", src: GOOGLE_PRODUCT("sheets") },
  { name: "Notion", domain: "notion.so" },
  { name: "Airtable", domain: "airtable.com" },
  { name: "Calendly", domain: "calendly.com" },
  { name: "Zapier", domain: "zapier.com" },
  { name: "HubSpot", domain: "hubspot.com" },
  { name: "Salesforce", domain: "salesforce.com" },
  { name: "Zendesk", domain: "zendesk.com" },
  { name: "Intercom", domain: "intercom.com" },
  { name: "Shopify", domain: "shopify.com" },
  { name: "WooCommerce", domain: "woocommerce.com" },
  { name: "Square", domain: "squareup.com" },
  { name: "Paystack", domain: "paystack.com" },
  { name: "Flutterwave", domain: "flutterwave.com" },
  { name: "Stripe", domain: "stripe.com" },
  { name: "Twilio", domain: "twilio.com" },
];

const logo = (domain: string) => `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;

type App = (typeof INTEGRATIONS)[number];

function Logo({ app }: { app: App }) {
  return (
    <li className="flex size-24 shrink-0 items-center justify-center border-r border-black/10 sm:size-28">
      {/* eslint-disable-next-line @next/next/no-img-element -- a remote logo; next/image would need the host allow-listed */}
      <img alt={app.name} className="size-8" height={32} loading="lazy" src={app.src ?? logo(app.domain)} title={app.name} width={32} />
    </li>
  );
}

/** One drifting row. The list is rendered twice so the loop has no seam; the copy is hidden from screen readers. */
function LogoRow({ apps, reverse = false }: { apps: App[]; reverse?: boolean }) {
  return (
    <div className={styles.row}>
      <div className={`${styles.track} ${reverse ? styles.reverse : ""}`}>
        <ul className="flex">
          {apps.map((app) => (
            <Logo app={app} key={app.name} />
          ))}
        </ul>
        <ul aria-hidden className="flex">
          {apps.map((app) => (
            <Logo app={app} key={app.name} />
          ))}
        </ul>
      </div>
    </div>
  );
}

export function AgentsIntegrations() {
  // No bottom padding: the infrastructure tabs continue this frame directly below.
  return (
    <section className="px-4 sm:px-9">
      {/* Joined to the Dayroom story above: its bottom edge and corner crosses are our top. */}
      <div className="relative mx-auto max-w-7xl border border-t-0 border-black/10">
        {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
          <Cross key={`${x}-${y}`} x={x} y={y} />
        ))}
        <div className="border-b border-black/10 px-6 py-10 sm:px-8 sm:py-12">
          <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] text-balance sm:text-4xl">
            Connects to the tools you already use.
          </h2>
        </div>

        <dl className="grid grid-cols-2 border-b border-black/10">
          {STATS.map((stat, index) => (
            <div key={stat.label} className={`flex flex-col items-center px-6 py-8 sm:py-10 ${index > 0 ? "border-l border-black/10" : ""}`}>
              <dd className="text-4xl leading-none font-medium tracking-[-0.03em] tabular-nums sm:text-5xl">{stat.value}</dd>
              <dt className="mt-3 text-xs tracking-[0.08em] text-black/55 uppercase">{stat.label}</dt>
            </div>
          ))}
        </dl>

        {/* Two bordered strips of logo cells, drifting in opposite directions. */}
        <div className="border-b border-black/10">
          <LogoRow apps={INTEGRATIONS.slice(0, 12)} />
        </div>
        <LogoRow apps={INTEGRATIONS.slice(12)} reverse />
      </div>
    </section>
  );
}
