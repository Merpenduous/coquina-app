// Settings > About (launch audit S2): the rows, their order and their addresses.
import { describe, expect, test } from 'vitest';
import { ABOUT_SITE, AboutUrls, aboutLinks, NO_MAIL_APP, SUPPORT_EMAIL, supportMailto } from '../../src';

describe('About links', () => {
  test('the four rows, in the Flutter order, on the public site', () => {
    const rows = aboutLinks({ signedIn: true, version: 'Coquina 2.0.0 (1013) · built in' });
    expect(rows.map((r) => r.label)).toEqual(['Privacy policy', 'Terms of Use', 'Delete my account', 'Contact support']);
    expect(ABOUT_SITE).toBe('https://coquina.cooking');
    expect(rows[0]!.href).toBe('https://coquina.cooking/privacy');
    expect(rows[1]!.href).toBe('https://coquina.cooking/terms');
    expect(rows[2]!.href).toBe('https://coquina.cooking/delete-account');
    expect(rows[3]!.href.startsWith(`mailto:${SUPPORT_EMAIL}?`)).toBe(true);
    expect(AboutUrls.deleteAccount).toBe(rows[2]!.href);
  });

  test('signed in, Delete my account goes to Settings\' own delete; signed out, to the web page', () => {
    const inRow = aboutLinks({ signedIn: true }).find((r) => r.id === 'delete')!;
    const outRow = aboutLinks({ signedIn: false }).find((r) => r.id === 'delete')!;
    expect(inRow.inApp).toBe(true);
    expect(inRow.detail).toContain('coquina.cooking/delete-account');
    expect(outRow.detail).toContain('coquina.cooking/delete-account');
    expect(`${inRow.detail} ${outRow.detail}`).not.toContain('classical.coffee');
    expect(outRow.inApp).toBe(false);
    expect(outRow.href).toBe(AboutUrls.deleteAccount);
    // Every other row opens outside the app.
    expect(aboutLinks({ signedIn: true }).filter((r) => r.inApp).map((r) => r.id)).toEqual(['delete']);
  });

  test('Contact support: the subject, and the running version in the body', () => {
    expect(supportMailto()).toBe(`mailto:${SUPPORT_EMAIL}?subject=Coquina%20support`);
    expect(supportMailto('  ')).toBe(`mailto:${SUPPORT_EMAIL}?subject=Coquina%20support`);
    const m = supportMailto('Coquina 2.0.0 (1013) · update 12.03.26.8a');
    const body = decodeURIComponent(new URL(m.replace('mailto:', 'mailto://')).searchParams.get('body') ?? '');
    expect(body.endsWith('---\nCoquina 2.0.0 (1013) · update 12.03.26.8a')).toBe(true);
    expect(m).not.toContain(' '); // encoded: mail apps split on raw spaces
    expect(NO_MAIL_APP).toContain(SUPPORT_EMAIL);
  });
});
