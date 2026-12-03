// The website's address (Todd, 2026-12-03: coquina.cooking) and the earlier ones links are still read from.
import { describe, expect, test } from 'vitest';
import { FamilyLinks, InviteCodes, KrogerAuth, LEGACY_SITE_ORIGINS, SITE_ORIGIN, SITE_ORIGINS, siteUrl } from '../../src';

describe('site hosts', () => {
  test('new links use coquina.cooking', () => {
    expect(SITE_ORIGIN).toBe('https://coquina.cooking');
    expect(siteUrl('/terms')).toBe('https://coquina.cooking/terms');
    expect(siteUrl('privacy')).toBe('https://coquina.cooking/privacy');
    expect(InviteCodes.link('ABCD2345')).toBe('https://coquina.cooking/join/ABCD2345');
    expect(FamilyLinks.LINK_BASE).toBe('https://coquina.cooking/family/');
    expect(KrogerAuth.redirectUri).toBe('https://coquina.cooking/kroger/callback');
  });

  test('the earlier addresses are still accepted, newest first', () => {
    expect(LEGACY_SITE_ORIGINS).toEqual(['https://coquina.classical.coffee', 'https://recipe-14bb2.web.app']);
    expect(SITE_ORIGINS).toEqual(['https://coquina.cooking', ...LEGACY_SITE_ORIGINS]);
    for (const origin of SITE_ORIGINS) {
      expect(InviteCodes.fromLink(`${origin}/join/HJKM2345`)).toBe('HJKM2345');
      expect(FamilyLinks.codeFrom(`${origin}/family/HJKM2345`)).toBe('HJKM2345');
      expect(KrogerAuth.isCallback(`${origin}/kroger/callback?code=c&state=s`)).toBe(true);
    }
    // The app's own links too.
    expect(InviteCodes.fromLink('coquina://join/HJKM2345')).toBe('HJKM2345');
    expect(FamilyLinks.codeFrom('coquina://family/HJKM2345')).toBe('HJKM2345');
    expect(KrogerAuth.isCallback('coquina://kroger/callback?code=c&state=s')).toBe(true);
    // Not any look-alike host.
    expect(InviteCodes.fromLink('https://classical.coffee/join/HJKM2345')).toBeNull();
    expect(FamilyLinks.codeFrom('https://coquina.cooking.evil.example/family/HJKM2345')).toBeNull();
  });
});
