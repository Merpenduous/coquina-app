// The public website's address, in one place (Todd, 2026-12-03: the site moves to coquina.cooking). Every link Coquina
// hands out (invites, About, Packs, Terms, the Kroger sign-in return page) is built from SITE_ORIGIN; links people
// already have keep working: LEGACY_SITE_ORIGINS are the website's earlier addresses, which parsers still accept
// (coquina.classical.coffee now answers with a 301 to the same path here; recipe-14bb2.web.app still serves the legal
// pages and the old /join page). The website's twin is web/site/config.js SITE.origin in Merpenduous/coquina.

/** The public website (web/site/config.js SITE.origin). */
export const SITE_ORIGIN = 'https://coquina.cooking';

/** The website's earlier addresses, newest first: links on them are still read as Coquina links. */
export const LEGACY_SITE_ORIGINS: readonly string[] = ['https://coquina.classical.coffee', 'https://recipe-14bb2.web.app'];

/** SITE_ORIGIN then LEGACY_SITE_ORIGINS: every https address a Coquina web link may start with. */
export const SITE_ORIGINS: readonly string[] = [SITE_ORIGIN, ...LEGACY_SITE_ORIGINS];

/** "/terms" -> "https://coquina.cooking/terms". */
export const siteUrl = (path: string): string => `${SITE_ORIGIN}${path.startsWith('/') ? path : `/${path}`}`;
