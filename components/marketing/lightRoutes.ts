// Marketing routes drawn on white: the page, the nav and the footer.
const LIGHT_ROUTES = ["/agents", "/infrastructure/cost-control"];

export function isLightMarketingPath(pathname: string | null | undefined): boolean {
  return !!pathname && LIGHT_ROUTES.includes(pathname);
}
