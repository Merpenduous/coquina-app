// Settings > About (store readiness, launch audit S2): the version line, then Privacy policy, Terms of Use, Delete my
// account and Contact support. The Flutter app had the same section; Apple 5.1.1 wants the privacy policy reachable
// inside the app, and Play wants the account deletion page findable from it too.
//
// The website's Account page shows the same links (web/src/views/account.js). The addresses are the public site's
// (web/site/config.js: origin and supportEmail; siteHosts.ts SITE_ORIGIN, coquina.cooking since 2026-12-03); the same
// texts are also served on recipe-14bb2.web.app.
import { SITE_ORIGIN } from './siteHosts';

/** The public website (web/site/config.js SITE.origin). */
export const ABOUT_SITE = SITE_ORIGIN;

/** Where questions and requests go: the address the privacy policy, terms and delete-account page already give
 * (web/site/config.js SITE.supportEmail). */
export const SUPPORT_EMAIL = 'app.support@coquina.cooking';

export const AboutUrls = {
  privacy: `${ABOUT_SITE}/privacy`,
  terms: `${ABOUT_SITE}/terms`,
  deleteAccount: `${ABOUT_SITE}/delete-account`,
} as const;

/** A mailto: for Contact support, with the subject filled in and, when known, the running version in the body (so a
 * reply can say whether an update fixes it). The version is the line Settings shows ("Coquina 2.0.0 (1013) · built in"). */
export function supportMailto(version?: string | null): string {
  const subject = encodeURIComponent('Coquina support');
  const v = (version ?? '').trim();
  if (v === '') return `mailto:${SUPPORT_EMAIL}?subject=${subject}`;
  const body = encodeURIComponent(`\n\n\n---\n${v}`);
  return `mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${body}`;
}

export type AboutLinkId = 'privacy' | 'terms' | 'delete' | 'support';

/** One row of the About section. `href` opens outside the app (browser or mail app); `inApp` rows act inside it (the
 * delete row goes to Settings' own Delete account, and `href` is the web page that does the same without the app). */
export interface AboutLink {
  readonly id: AboutLinkId;
  readonly label: string;
  readonly detail: string;
  readonly href: string;
  readonly inApp: boolean;
}

/** The About rows in their order. Signed in, the delete row goes to Settings' own Delete account (`inApp`). Signed out,
 * Settings' button only clears this phone, so the row opens the web page, which deletes an account without the app. */
export function aboutLinks(opts: { version?: string | null; signedIn: boolean }): readonly AboutLink[] {
  return [
    { id: 'privacy', label: 'Privacy policy', detail: 'What Coquina keeps, and why.', href: AboutUrls.privacy, inApp: false },
    { id: 'terms', label: 'Terms of Use', detail: 'The rules for using Coquina.', href: AboutUrls.terms, inApp: false },
    {
      id: 'delete',
      label: 'Delete my account',
      detail: opts.signedIn
        ? 'In the app: Account and data, above. Or on the web: coquina.cooking/delete-account'
        : 'Signed out: opens coquina.cooking/delete-account. Or sign in, then delete it here.',
      href: AboutUrls.deleteAccount,
      inApp: opts.signedIn,
    },
    { id: 'support', label: 'Contact support', detail: SUPPORT_EMAIL, href: supportMailto(opts.version), inApp: false },
  ];
}

/** Said when no mail app opens the mailto. */
export const NO_MAIL_APP = `No email app opened. Write to ${SUPPORT_EMAIL}.`;
