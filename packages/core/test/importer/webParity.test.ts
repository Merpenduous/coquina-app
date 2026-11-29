// Twin of coquina_flutter test/importer/importer_web_parity_test.dart: parity with the real Kotlin :importer (jsoup
// 1.24.1, OkHttp 5.5.1, kotlinx-serialization 1.13.0, JDK 21). fixtures/importer/importer_web_parity.json holds inputs
// AND what the compiled Kotlin returned for them: hand cases plus 500 seeded random HTML snippets. It pins the jsoup
// layer (text, html pretty printer, wholeText, data, abs:, selectors, entities), the OkHttp URL port and TextUtils.
// The page-level cases (fixtures, generated pages) are in importer.test.ts.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { J, Jsoup } from '../../src/importer/jsoup';
import { TextUtils } from '../../src/importer/textUtils';

type Case = Record<string, unknown>;
const d = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'importer', 'importer_web_parity.json'), 'utf8')) as Record<string, unknown>;
const cases = (key: string): Case[] => d[key] as Case[];
const q = (v: unknown): string => JSON.stringify(v);

/** jsoup keeps a CR in text; html5lib and parse5 turn CR LF and CR into LF while reading (an accepted deviation). */
const lf = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : Array.isArray(v) ? v.map(lf) : v);
/** Runs of spaces compared as one (see the Dart test: html() may differ by a space inside a line). */
const spaces = (v: unknown): string | null => (typeof v === 'string' ? v.replace(/ {2,}/g, ' ') : null);
/** The harness wrote its answers with Java's UTF-8 encoder, which writes a lone surrogate as '?'. */
function asWritten(v: unknown): unknown {
  if (typeof v === 'string') {
    let b = '';
    for (let i = 0; i < v.length; i++) {
      const c = v.charCodeAt(i);
      const high = c >= 0xd800 && c <= 0xdbff;
      const low = c >= 0xdc00 && c <= 0xdfff;
      if (high && i + 1 < v.length && v.charCodeAt(i + 1) >= 0xdc00 && v.charCodeAt(i + 1) <= 0xdfff) {
        b += v[i]! + v[i + 1]!;
        i++;
      } else if (high || low) b += '?';
      else b += v[i]!;
    }
    return b;
  }
  if (Array.isArray(v)) return v.map(asWritten);
  return v;
}

function noMismatches(bad: string[]): void {
  if (bad.length > 0) expect.fail(`${bad.length} mismatch(es):\n${bad.slice(0, 40).join('\n')}`);
}

test('jsoup layer: text, html, wholeText, data, abs:, select on 530 snippets', () => {
  const bad: string[] = [];
  // The Dart port's accepted deviations (a whitespace difference inside one line; see its test).
  const known = new Set([72, 137, 483]);
  const snippets = cases('snippets');
  let checked = 0;
  snippets.forEach((c, index) => {
    if (known.has(index)) return;
    checked++;
    const input = c['in'] as string;
    const doc = Jsoup.parse(input, 'https://base.test/dir/page');
    const body = J.body(doc)!;
    let reported = false;
    const check = (what: string, got: unknown, want: unknown): void => {
      if (reported || q(asWritten(got)) === q(lf(want))) return;
      reported = true; // the first difference per snippet is enough
      bad.push(`#${index} ${q(input)} ${what}\n  ts:     ${q(got)}\n  kotlin: ${q(want)}`);
    };
    check('docText', J.text(doc), c['docText']);
    check('bodyText', J.text(body), c['bodyText']);
    check('bodyHtml', spaces(J.html(body)), spaces(c['bodyHtml']));
    check('bodyWhole', J.wholeText(body), c['bodyWhole']);
    check('title', J.title(doc), c['title']);
    check('linesOf(html)', TextUtils.linesOf(J.html(body)), c['linesOfBodyHtml']);
    check('select p', J.select(doc, 'p').length, c['selectP']);
    check('select itemprop', J.select(doc, '[itemprop=name]').length, c['selectItemprop']);
    const els = J.allElements(body).slice(1);
    const want = c['elements'] as Case[];
    if (els.length !== want.length) {
      check('element count', els.map(J.normalName), want.map((e) => e['tag']));
      return;
    }
    els.forEach((e, i) => {
      check(`[${i}] tag`, J.normalName(e), want[i]!['tag']);
      check(`[${i}] text`, J.text(e), want[i]!['text']);
      check(`[${i}] html`, spaces(J.html(e)), spaces(want[i]!['html']));
      check(`[${i}] data`, J.data(e), want[i]!['data']);
      check(`[${i}] children`, J.children(e).length, want[i]!['own']);
      check(`[${i}] abs:src`, J.attr(e, 'abs:src'), want[i]!['absSrc']);
    });
  });
  expect(checked).toBe(527);
  noMismatches(bad);
});

test('entity decoding: Parser.unescapeEntities and the parser', () => {
  const bad: string[] = [];
  for (const c of cases('unescape')) {
    const s = c['in'] as string;
    if (asWritten(Jsoup.unescapeEntities(s, false)) !== c['text']) bad.push(`text ${q(s)}: ${q(Jsoup.unescapeEntities(s, false))}`);
    if (asWritten(Jsoup.unescapeEntities(s, true)) !== c['attr']) bad.push(`attr ${q(s)}: ${q(Jsoup.unescapeEntities(s, true))}`);
    const parsedText = J.text(J.selectFirst(Jsoup.parse(`<p>${s}</p>`), 'p')!);
    if (s === '&#xD800;') {
      // As in Dart: the HTML parser turns a surrogate reference into U+FFFD; jsoup keeps the lone surrogate.
      expect(parsedText).toBe('�');
      continue;
    }
    if (asWritten(parsedText) !== c['parsedText']) bad.push(`parsed text ${q(s)}: ${q(parsedText)} vs ${q(c['parsedText'])}`);
    const parsedAttr = J.attr(J.selectFirst(Jsoup.parse(`<p title="${s}"></p>`), 'p')!, 'title');
    if (asWritten(parsedAttr) !== c['parsedAttr']) bad.push(`parsed attr ${q(s)}: ${q(parsedAttr)} vs ${q(c['parsedAttr'])}`);
  }
  noMismatches(bad);
});

test('TextUtils.clean', () => {
  const bad = cases('clean')
    .filter((c) => asWritten(TextUtils.clean(c['in'] as string)) !== c['out'])
    .map((c) => `${q(c['in'])}\n  ts:     ${q(TextUtils.clean(c['in'] as string))}\n  kotlin: ${q(c['out'])}`);
  noMismatches(bad);
});

test('TextUtils.linesOf, splitInstructions, stripStepNumber', () => {
  const bad: string[] = [];
  for (const c of cases('linesOf')) {
    const s = c['in'] as string;
    if (q(TextUtils.linesOf(s)) !== q(c['lines'])) bad.push(`lines ${q(s)}: ${q(TextUtils.linesOf(s))} vs ${q(c['lines'])}`);
    if (q(TextUtils.splitInstructions(s)) !== q(c['split'])) bad.push(`split ${q(s)}: ${q(TextUtils.splitInstructions(s))} vs ${q(c['split'])}`);
    if (TextUtils.stripStepNumber(s) !== c['strip']) bad.push(`strip ${q(s)}: ${q(TextUtils.stripStepNumber(s))}`);
  }
  noMismatches(bad);
});

test('TextUtils.minutes and exactMinutes', () => {
  const bad: string[] = [];
  for (const c of cases('minutes')) {
    const s = c['in'] as string;
    if (TextUtils.minutes(s) !== c['minutes']) bad.push(`minutes ${q(s)}: ${TextUtils.minutes(s)} vs ${c['minutes']}`);
    if (TextUtils.exactMinutes(s) !== c['exact']) bad.push(`exact ${q(s)}: ${TextUtils.exactMinutes(s)} vs ${c['exact']}`);
  }
  noMismatches(bad);
});

test('TextUtils.yieldOf and servingsIn', () => {
  const bad: string[] = [];
  for (const c of cases('yield')) {
    const s = c['in'] as string;
    const y = TextUtils.yieldOf(s);
    if (y.servings !== c['servings'] || y.yieldText !== c['yieldText']) bad.push(`yield ${q(s)}: ${q(y)}`);
    if (TextUtils.servingsIn(s) !== c['servingsIn']) bad.push(`servingsIn ${q(s)}: ${TextUtils.servingsIn(s)}`);
  }
  noMismatches(bad);
});

test('TextUtils.tags', () => {
  const bad: string[] = [];
  for (const c of cases('tags')) {
    const got = TextUtils.tags(c['raw'] as string[], c['title'] as string);
    if (q(got) !== q(c['out'])) bad.push(`${q(c['raw'])}: ${q(got)} vs ${q(c['out'])}`);
  }
  noMismatches(bad);
});

test('OkHttp URL port: resolveUrl and hostName', () => {
  const bad: string[] = [];
  for (const c of cases('urls')) {
    const url = c['url'] as string;
    const base = c['base'] as string;
    const got = TextUtils.resolveUrl(url, base);
    if (got !== c['resolved']) bad.push(`resolve ${q(url)} @ ${q(base)}: ${q(got)} vs ${q(c['resolved'])}`);
    if (TextUtils.hostName(url) !== c['host']) bad.push(`host ${q(url)}: ${TextUtils.hostName(url)} vs ${c['host']}`);
  }
  noMismatches(bad);
});
