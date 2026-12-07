import DevDbBanner from "@/components/DevDbBanner";
import PrismMark from "@/components/PrismMark";
import ThemeSwitcher from "@/components/ThemeSwitcher";
import { getUserAndProfile } from "@/lib/auth";
import HeaderTools from "./HeaderTools";
import SignOut from "./SignOut";
import { HeaderRow } from "./HeaderLang";
import MainNav from "./MainNav";
import CommandPalette from "./federal/_components/CommandPalette";
import GuidePanel from "./federal/_components/GuidePanel";
import { loadFederalReadAccess } from "@/lib/un/federal-read-access";

export default async function AdminHeader({
  orgName,
  country,
  previewCountry,
  dense,
}: {
  active: "federal";
  orgName?: string | null;
  viewer?: boolean;
  /** Show the country switch in the top right: the admin dashboard only. */
  country?: boolean;
  previewCountry?: string;
  /** One-screen desktop dashboard: full width and a shorter bar (only at the `desk` size; phones keep the usual header). */
  dense?: boolean;
}) {
  const { user, profile } = await getUserAndProfile();
  const accountName = profile?.full_name?.trim() || user?.email;
  // the whole-portfolio pages refuse someone who reads only some use cases, so the menu does not offer them
  const tools = user && profile?.org_id ? await loadFederalReadAccess(profile.org_id, user.id, profile.role).then((a) => a.allCases).catch(() => false) : false;

  // The switcher sits outside <header>: backdrop-blur makes the header the
  // containing block for fixed children, which pinned it over "Sign out".
  return (
    <>
      <header className="safe-top border-b border-line bg-paper/80 backdrop-blur">
        <DevDbBanner />
        <HeaderRow className={`mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6 ${dense ? "desk:max-w-[120rem] desk:py-2" : ""}`}>
          <div className="flex min-w-0 shrink-0 items-center gap-2.5">
            <PrismMark />
            {/* Wordmark hides at phone width so the nav never meets the logo. */}
            <span className="hidden font-mono text-sm tracking-widest uppercase sm:inline">
              Prism
            </span>
            {orgName && (
              <span
                className="ms-1 hidden max-w-40 truncate rounded-full border border-lit/50 bg-lit-soft/40 px-2 py-0.5 font-mono text-xs tracking-widest text-lit-deep uppercase sm:inline-block"
                title={orgName}
              >
                {orgName}
              </span>
            )}
          </div>
          <nav
            aria-label="Admin"
            className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[13px] sm:gap-x-4 sm:text-sm"
          >
            {/* Ctrl/Command + K: jump to a page, use case or stage. PRISM_PALETTE=0 switches it off with no rebuild. */}
            {process.env.PRISM_PALETTE !== "0" && <CommandPalette tools={tools} guide={process.env.PRISM_GUIDE === "1"} />}
            {/* Prism Guide: a header button and the palette's Ask line. Off unless PRISM_GUIDE=1 (read at run time, no rebuild). */}
            {process.env.PRISM_GUIDE === "1" && <GuidePanel />}
            <HeaderTools country={country} previewCountry={previewCountry} />
            {/* One-screen desktop: the palette picker sits in the bar instead of floating over the corner of the register. */}
            {dense && <span className="hidden desk:inline-flex"><ThemeSwitcher variant="inline" /></span>}
            <div className="flex min-w-0 max-w-full items-center gap-2.5 sm:gap-3">
              {accountName && (
                <bdi className="max-w-[min(55vw,16rem)] truncate font-medium text-ink" title={accountName}>
                  {accountName}
                </bdi>
              )}
              <form action="/auth/signout" method="post" className="shrink-0">
                <SignOut />
              </form>
            </div>
          </nav>
        </HeaderRow>
        <MainNav tools={tools} dense={dense} />
      </header>
      {dense ? <div className="desk:hidden"><ThemeSwitcher /></div> : <ThemeSwitcher />}
    </>
  );
}
