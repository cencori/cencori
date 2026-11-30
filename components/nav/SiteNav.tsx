"use client";
import { browserAuth } from "@/lib/auth/browser-auth";

import { ArrowUpRight03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type CSSProperties } from "react";
import { supabase } from "@/lib/supabaseClient";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { MobileMenu } from "./MobileMenu";
import {
  developerNavigationMenus,
  navigationMenus,
  type DeveloperDropdownMenu,
} from "./nav-data";
import styles from "./SiteNav.module.css";

function CencoriLogo({ className = "" }: { className?: string }) {
  return (
    <Image
      alt="Cencori"
      className={`${styles.logo} ${className}`.trim()}
      height={63}
      priority
      sizes="(max-width: 720px) 120px, 200px"
      src="/logos/w.png"
      width={524}
    />
  );
}

type PreviewChip = { readonly label: string; readonly href: string };

type GroupedItem = {
  readonly href: string;
  readonly label: string;
  readonly tagline?: string;
  readonly description: string;
  readonly preview?: readonly PreviewChip[];
  readonly link?: { readonly href: string; readonly label: string };
};

type ItemGroup = {
  readonly label: string;
  readonly items: readonly GroupedItem[];
};

type StaticGroup = {
  readonly label: string;
  readonly items: readonly PreviewChip[];
};

function GroupedMegaMenu({
  id,
  label,
  groups,
  staticGroups,
  onNavigate,
}: {
  id: string;
  label: string;
  groups: readonly ItemGroup[];
  staticGroups?: readonly StaticGroup[];
  onNavigate: () => void;
}) {
  const items = groups.flatMap((group) =>
    group.items.map((item) => ({ ...item, group: group.label })),
  );
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const active = items.find((item) => item.label === activeLabel) ?? null;
  const hasStatic =
    Array.isArray(staticGroups) && staticGroups.length > 0;

  return (
    <section
      aria-label={`${label} navigation`}
      className={styles.megaMenu}
      id={`mega-menu-${id}`}
    >
      <div
        className={`${styles.megaMenuInner} ${hasStatic ? styles.megaMenuInnerInfra : styles.megaMenuInnerProducts}`}
      >
        <div
          className={
            groups.length > 1 ? styles.productsGroups : styles.singleGroup
          }
        >
          {groups.map((group) => (
            <div className={styles.productGroup} key={group.label}>
              <p className={styles.productGroupLabel}>{group.label}</p>
              <div
                aria-label={`${group.label} ${label.toLowerCase()}`}
                className={styles.megaLinkList}
              >
                {group.items.map((item) => {
                  const isActive = active?.label === item.label;
                  return (
                    <Link
                      className={
                        isActive
                          ? `${styles.productItem} ${styles.productItemActive}`
                          : styles.productItem
                      }
                      data-active={isActive ? "" : undefined}
                      href={item.href}
                      key={item.label}
                      onClick={onNavigate}
                      onFocus={() => setActiveLabel(item.label)}
                      onMouseEnter={() => setActiveLabel(item.label)}
                    >
                      <span className={styles.productItemLabel}>
                        <span>{item.label}</span>
                        <HugeiconsIcon
                          color="currentColor"
                          icon={ArrowUpRight03Icon}
                          size={14}
                          strokeWidth={1.9}
                        />
                      </span>
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className={styles.productPreview} aria-live="polite">
          {active ? (
            <div className={styles.productPreviewBody} key={active.label}>
              <p className={styles.productPreviewTitle}>{active.label}</p>
              <p className={styles.productPreviewDesc}>{active.description}</p>
              {active.preview ? (
                <ul className={styles.productChips}>
                  {active.preview.map((chip, index) => (
                    <li
                      key={chip.label}
                      style={{ "--chip-index": index } as CSSProperties}
                    >
                      <Link href={chip.href} onClick={onNavigate}>
                        {chip.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
              {active.link ? (
                <Link
                  className={styles.productPreviewLink}
                  href={active.link.href}
                  onClick={onNavigate}
                >
                  <span>{active.link.label}</span>
                  <HugeiconsIcon
                    color="currentColor"
                    icon={ArrowUpRight03Icon}
                    size={14}
                    strokeWidth={1.9}
                  />
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>

        {staticGroups && staticGroups.length > 0
          ? staticGroups.map((group) => (
              <div className={styles.staticGroup} key={group.label}>
                <p className={styles.productGroupLabel}>{group.label}</p>
                <div
                  aria-label={`${group.label}`}
                  className={styles.megaLinkList}
                >
                  {group.items.map((item) => (
                    <Link
                      className={styles.deployLink}
                      href={item.href}
                      key={item.label}
                      onClick={onNavigate}
                    >
                      <span>{item.label}</span>
                      <HugeiconsIcon
                        color="currentColor"
                        icon={ArrowUpRight03Icon}
                        size={13}
                        strokeWidth={1.9}
                      />
                    </Link>
                  ))}
                </div>
              </div>
            ))
          : null}
      </div>
    </section>
  );
}

function MegaMenu({
  menu,
  onNavigate,
}: {
  menu:
    | (typeof navigationMenus)[number]
    | DeveloperDropdownMenu;
  onNavigate: () => void;
}) {
  if (menu.id === "products" || menu.id === "dev-products") {
    return (
      <GroupedMegaMenu
        id={menu.id}
        label={menu.label}
        groups={menu.groups}
        onNavigate={onNavigate}
      />
    );
  }

  if (
    menu.id === "infrastructure" ||
    menu.id === "dev-solutions"
  ) {
    return (
      <GroupedMegaMenu
        id={menu.id}
        label={menu.label}
        groups={menu.groups}
        staticGroups={"staticGroups" in menu ? menu.staticGroups : undefined}
        onNavigate={onNavigate}
      />
    );
  }

  if (menu.id === "industries" || menu.id === "research") {
    return (
      <GroupedMegaMenu
        id={menu.id}
        label={menu.label}
        groups={menu.groups}
        staticGroups={"staticGroups" in menu ? menu.staticGroups : undefined}
        onNavigate={onNavigate}
      />
    );
  }

  const hasSecondary =
    "secondary" in menu &&
    Array.isArray(menu.secondary) &&
    menu.secondary.length > 0;

  return (
    <section
      aria-label={`${menu.label} navigation`}
      className={styles.megaMenu}
      id={`mega-menu-${menu.id}`}
    >
      <div
        className={`${styles.megaMenuInner} ${hasSecondary ? "" : styles.megaMenuInnerSingle} ${menu.id === "company" ? styles.megaMenuInnerCompany : ""}`.trim()}
        key={menu.id}
      >
        <div className={styles.megaPrimary}>
          <p className={styles.productGroupLabel}>{menu.eyebrow}</p>
          <div
            aria-label={`${menu.label} featured links`}
            className={styles.megaLinkList}
          >
            {menu.primary.map((item) => (
              <Link
                className={styles.megaPrimaryLink}
                href={item.href}
                key={item.label}
                onClick={onNavigate}
              >
                <span className={styles.megaPrimaryLabel}>
                  <span>{item.label}</span>
                  <HugeiconsIcon
                    color="currentColor"
                    icon={ArrowUpRight03Icon}
                    size={16}
                    strokeWidth={1.4}
                  />
                </span>
              </Link>
            ))}
          </div>
        </div>
        {hasSecondary ? (
        <div className={styles.staticGroup}>
          <p className={styles.productGroupLabel}>{menu.secondaryLabel}</p>
          <div
            aria-label={`${menu.label} additional links`}
            className={styles.megaLinkList}
          >
            {menu.secondary.map((item) => (
              <Link
                className={styles.deployLink}
                href={item.href}
                key={item.label}
                onClick={onNavigate}
              >
                <span>{item.label}</span>
                <HugeiconsIcon
                  color="currentColor"
                  icon={ArrowUpRight03Icon}
                  size={13}
                  strokeWidth={1.9}
                />
              </Link>
            ))}
          </div>
        </div>
        ) : null}
      </div>
    </section>
  );
}

export function SiteNav({
  className = "",
  solid = false,
  developers = false,
  business = false,
  light = false,
}: {
  className?: string;
  // Drawn on white, for marketing pages with a white background.
  light?: boolean;
  solid?: boolean;
  // The business.cencori.com variant: the main menus with a "Business"
  // wordmark, and Log in / Sign up into a business trial.
  business?: boolean;
  // Force the developers variant (developer menus, "Developers" wordmark,
  // Log in / Sign up actions) on routes outside /developers* — e.g. the
  // models pages. When absent, the variant is derived from the pathname.
  developers?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const [mobileSub, setMobileSub] = useState<string | null>(null);
  const pathname = usePathname();
  const isDevelopers =
    developers ||
    pathname === "/developers" ||
    pathname?.startsWith("/developers/") ||
    pathname === "/ai-gateway";
  const isBusiness = !isDevelopers && business;
  const isFrontDoor = isDevelopers || isBusiness;
  const menus = isDevelopers ? developerNavigationMenus : navigationMenus;
  const signupPath = isBusiness ? "/signup?for=business" : "/signup";
  const activeMenuData = menus.find((menu) => menu.id === activeMenu);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  // Auth-aware actions: a signed-in visitor on /developers should go straight
  // to the dashboard, not through the sign-in form again (e.g. signed in in
  // another tab — the session is shared via cookies). Expired sessions report
  // no user, so the Log in / Sign up links remain.
  useEffect(() => {
    let cancelled = false;
    browserAuth.getSession().then(({ data }) => {
      if (!cancelled && data.session?.user) setIsAuthenticated(true);
    });
    const {
      data: { subscription },
    } = browserAuth.onAuthStateChange((event, session) => {
      if (cancelled) return;
      if (event === "SIGNED_IN" && session?.user) setIsAuthenticated(true);
      else if (event === "SIGNED_OUT") setIsAuthenticated(false);
    });
    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    document.body.style.overflow = menuOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [menuOpen]);

  const closeMobile = () => {
    setMenuOpen(false);
    setMobileSub(null);
  };

  return (
    <div
      className={[
        styles.navShell,
        solid ? styles.siteNavSolid : "",
        light ? styles.navLight : "",
        activeMenuData ? styles.navShellOpen : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setActiveMenu(null);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setActiveMenu(null);
          (event.target as HTMLElement).blur();
        }
      }}
      onMouseLeave={() => setActiveMenu(null)}
    >
      <header className={solid ? styles.navSolid : styles.nav}>
        <Link className={styles.brand} href="/" aria-label="Cencori home">
          <CencoriLogo className={styles.brandLogo} />
          {isFrontDoor ? (
            <span className="font-inter text-lg font-medium normal-case tracking-tight">
              {isBusiness ? "Business" : "Developers"}
            </span>
          ) : null}
        </Link>

        <div
          aria-label="Primary navigation"
          className={
            isFrontDoor
              ? `${styles.desktopNav} ${styles.desktopNavBare}`
              : styles.desktopNav
          }
        >
          {menus.map((menu) =>
            "href" in menu ? (
              <Link
                className={`${styles.navTrigger} no-underline`}
                href={menu.href}
                key={menu.id}
              >
                {menu.label}
              </Link>
            ) : (
              <button
                aria-controls={`mega-menu-${menu.id}`}
                aria-expanded={activeMenu === menu.id}
                className={styles.navTrigger}
                data-active={activeMenu === menu.id ? "" : undefined}
                key={menu.id}
                onClick={() =>
                  setActiveMenu((current) =>
                    current === menu.id ? null : menu.id,
                  )
                }
                onFocus={() => setActiveMenu(menu.id)}
                onMouseEnter={() => setActiveMenu(menu.id)}
                type="button"
              >
                {menu.label}
              </button>
            ),
          )}
        </div>

        <div className={styles.navActions}>
          {isFrontDoor ? (
            isAuthenticated ? (
              <Link className={styles.navCta} href={getConsoleUrl("/home")}>
                Dashboard
              </Link>
            ) : (
              <>
                <Link className={styles.navLogin} href={getConsoleUrl("/login")}>
                  Log in
                </Link>
                <Link className={styles.navCta} href={getConsoleUrl(signupPath)}>
                  Sign up
                </Link>
              </>
            )
          ) : (
            <>
              <Link
                className={styles.navConsole}
                href={getConsoleUrl(isAuthenticated ? "/home" : "/signup")}
              >
                Console
              </Link>
              <Link className={styles.navCta} href="/contact">
                Talk to us
                <HugeiconsIcon
                  color="currentColor"
                  icon={ArrowUpRight03Icon}
                  size={14}
                  strokeWidth={1.9}
                />
              </Link>
            </>
          )}
        </div>

        <button
          className={styles.menuButton}
          type="button"
          aria-expanded={menuOpen}
          aria-controls="future-menu"
          onClick={() => {
            if (menuOpen) closeMobile();
            else setMenuOpen(true);
          }}
        >
          <span>{menuOpen ? "Close" : "Menu"}</span>
        </button>
      </header>

      {activeMenuData && !("href" in activeMenuData) ? (
        <>
          <div
            className={solid ? styles.navBackdropSolid : styles.navBackdrop}
            aria-hidden="true"
          />
          <MegaMenu menu={activeMenuData} onNavigate={() => setActiveMenu(null)} />
        </>
      ) : null}

      <MobileMenu
        developers={isDevelopers}
        business={isBusiness}
        menus={menus}
        onNavigate={closeMobile}
        onSelectSub={setMobileSub}
        open={menuOpen}
        sub={mobileSub}
      />
    </div>
  );
}
