// The in-app browser (Flutter features/add/browser/browser_screen.dart and browser_view.dart; Todd's changes 1.0.17
// "Add a browser where there's an overlay button that says add to recipe box" and "Browser only shows when adding by
// site"). Opened only from Search for recipes. An address/search bar, back / forward / reload, a progress bar, and a
// floating "Add to recipe box" button that lights up when the page carries schema.org Recipe data. Tapping it imports
// the page already loaded (no second fetch), then the usual Check screen, then "Saved" with Open recipe / Keep browsing.
//
// Pop-ups: nothing is injected into pages but the one read-only script (and, rarely, a plain page change: goInstead). setSupportMultipleWindows is off, so a
// target=_blank link loads in this view and a script's window.open is dropped (as webview_flutter on Android).
//
// Recipe sites only (Todd 2026-12-03, so the App Store's "Unrestricted web access" answer is No): every page this
// browser is asked to open goes through core browserStep. A listed recipe site (core importer/recipeSites.ts) or a
// SafeSearch Google search loads here. Any other site is not shown here: a card offers to import the recipe from its
// link (Todd, feedback 2026-12-05: "It opens a new browser when it should stay in Coquina. I can't import") or to open it
// in the phone's browser, and this view stays where it was.
// Searches are Google with safe=active, put back on if a page drops it. A line under the address bar says so.
import { BrowserText, READ_PAGE_SCRIPT, browserOpen, browserStep, pageHasRecipe, type ImportError, type ImportResult } from '@coquina/core';
import { useEffect, useRef, useState, type ComponentType, type RefAttributes } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { WebView as RNWebView, type WebViewNavigation } from 'react-native-webview';
import type { AndroidWebViewProps } from 'react-native-webview/lib/WebViewTypes';
import { BackBar, Button } from '../components';
import { radius, space, useTheme } from '../theme';
import { useImmersive } from '../shellBar';

import { Icon } from '../icons';

/** What the screen calls on the web view. */
interface WebHandle {
  goBack(): void;
  goForward(): void;
  reload(): void;
  stopLoading(): void;
  injectJavaScript(script: string): void;
}

// react-native-webview 14's published type is the iOS, Android and Windows props intersected, which TypeScript reduces
// to never; the props used here are the shared ones, so the Android set types them.
const WebView = RNWebView as unknown as ComponentType<AndroidWebViewProps & RefAttributes<WebHandle>>;

type Panel = { kind: 'none' } | { kind: 'outside'; url: string } | { kind: 'importing' } | { kind: 'noRecipe' } | { kind: 'failed'; message: string } | { kind: 'saved'; id: string | null; said: string };

/** "https://www.allrecipes.com/recipe/21014/pancakes/" -> "allrecipes.com"; anything else as it is. */
export function siteOf(address: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i.exec(address.trim());
  return m === null ? address : m[1]!.replace(/^www\./i, '');
}

export function BrowserScreen({
  initialUrl,
  onClose,
  importHtml,
  addLabel = null,
  errorMessage,
  onReview,
  onOpenRecipe,
  onWriteOwn,
  onSnap,
  onImportLink = null,
}: {
  initialUrl: string | null;
  onClose: () => void;
  /** The URL importer on the page already loaded. */
  importHtml: (html: string, url: string) => ImportResult;
  /** The add button when recipes go to a shared box ("Add to Family"); null = "Add to recipe box". */
  addLabel?: string | null;
  errorMessage: (e: ImportError) => string;
  /** Opens the Check screen on the import; resolves with the saved recipe's id (null when it went on to a shared box)
   * and what happened there, or null when closed unsaved. */
  onReview: (result: Extract<ImportResult, { kind: 'success' }>) => Promise<{ id: string | null; said: string } | null>;
  onOpenRecipe: (id: string) => void;
  onWriteOwn: () => void;
  /** Snap a recipe; offered only while Advanced features are on. */
  onSnap: (() => void) | null;
  /** Imports the recipe from a link on a site this browser doesn't show (the Search for recipes importer); null = the
   * phone's browser opens it, as before. */
  onImportLink?: ((url: string) => void) | null;
}) {
  const t = useTheme();
  // Its own bottom bar (back, forward, Add): the shell's tab bar steps aside.
  useImmersive('browser');
  const web = useRef<WebHandle>(null);
  // The link typed on Search for recipes: a recipe site or a search opens here; another site opens in the phone's browser
  // (below) and this view starts empty.
  const opening = initialUrl === null ? null : browserOpen(initialUrl);
  const first = opening === null ? null : opening.step.kind === 'load' ? opening.url : opening.step.kind === 'loadInstead' ? opening.step.url : null;
  const [source, setSource] = useState<string | null>(first);
  const [address, setAddress] = useState(first ?? '');
  /** A page this browser doesn't show: the card (import it, or the phone's browser); tel: and mailto: go straight out. */
  const leaving = (u: string): void => {
    if (onImportLink !== null && /^https?:\/\//i.test(u)) setPanel({ kind: 'outside', url: u });
    else openOutside(u);
  };
  useEffect(() => {
    if (opening !== null && opening.step.kind === 'outside') leaving(opening.step.url);
    // Once, for the link the browser was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [hasRecipe, setHasRecipe] = useState(false);
  const [panel, setPanel] = useState<Panel>({ kind: 'none' });
  const page = useRef(0);
  const html = useRef<string | null>(null);
  /** The page asked for, waiting for its HTML (Add tapped before the read came back). */
  const waiting = useRef<((h: string | null) => void) | null>(null);

  // Android's Back (core misc/shellBack.ts): a page back in the browser's history, and from its first page back to
  // Search for recipes (the arrow's own step), never out of the whole add flow.
  const systemBack = (): void => {
    if (canBack) web.current?.goBack();
    else onClose();
  };

  /** Loads [u] here: a new address, or a reload when it is the one already asked for. */
  const show = (u: string): void => {
    if (source === u) web.current?.reload();
    setSource(u);
  };

  /** Opens [u] here in place of the page asked for (SafeSearch put back on, a Google result link unwrapped). */
  const goInstead = (u: string): void => {
    // A new address loads by itself; the same one again needs the page told to go there (the only other script this
    // browser runs, and it only navigates).
    if (source !== u) setSource(u);
    else web.current?.injectJavaScript(`window.location.assign(${JSON.stringify(u)}); true;`);
  };

  const submit = (): void => {
    const o = browserOpen(address);
    if (o === null) return;
    setEditing(false);
    if (o.step.kind === 'load') show(o.url);
    else if (o.step.kind === 'loadInstead') show(o.step.url);
    else if (o.step.kind === 'outside') {
      // Not a recipe site: the card offers to import it or open it outside; the bar goes back to the page still showing here.
      leaving(o.step.url);
      setAddress(url ?? '');
    }
  };

  const onNav = (n: Pick<WebViewNavigation, 'url' | 'canGoBack' | 'canGoForward'>): void => {
    setCanBack(n.canGoBack);
    setCanForward(n.canGoForward);
    setUrl(n.url);
    if (!editing) setAddress(n.url);
  };

  const readPage = (): void => web.current?.injectJavaScript(READ_PAGE_SCRIPT);

  const pageHtml = (): Promise<string | null> =>
    html.current !== null
      ? Promise.resolve(html.current)
      : new Promise((resolve) => {
          waiting.current = resolve;
          readPage();
          setTimeout(() => {
            if (waiting.current === resolve) {
              waiting.current = null;
              resolve(null);
            }
          }, 5000);
        });

  const add = async (): Promise<void> => {
    if (url === null || panel.kind === 'importing') return;
    const mine = page.current;
    setPanel({ kind: 'importing' });
    await new Promise((r) => setTimeout(r, 0)); // let "Reading the page…" show
    const h = await pageHtml();
    let result: ImportResult;
    try {
      result = h === null ? { kind: 'failure', error: 'UNKNOWN', detail: null } : importHtml(h, url);
    } catch {
      result = { kind: 'failure', error: 'UNKNOWN', detail: null };
    }
    if (mine !== page.current) {
      setPanel({ kind: 'none' });
      return;
    }
    if (result.kind === 'failure') {
      setPanel(result.error === 'NO_RECIPE' ? { kind: 'noRecipe' } : { kind: 'failed', message: errorMessage(result.error) });
      return;
    }
    setPanel({ kind: 'none' });
    const saved = await onReview(result);
    if (saved !== null) setPanel({ kind: 'saved', id: saved.id, said: saved.said });
  };

  const keepBrowsing = (): void => setPanel({ kind: 'none' });

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={BrowserText.title} onBack={onClose} onSystemBack={systemBack} />
      <View style={styles.bar}>
        <Pressable onPress={() => web.current?.goBack()} disabled={!canBack} accessibilityRole="button" accessibilityLabel="Back" style={styles.icon}>
          <Icon name="arrow_back_rounded" size={24} color={canBack ? t.onSurface : t.outlineVariant} />
        </Pressable>
        <Pressable onPress={() => web.current?.goForward()} disabled={!canForward} accessibilityRole="button" accessibilityLabel="Forward" style={styles.icon}>
          <Icon name="arrow_forward_rounded" size={24} color={canForward ? t.onSurface : t.outlineVariant} />
        </Pressable>
        <TextInput
          // The site, as Chrome shows it, until the bar is tapped (bug hunt 2026-12-02: a long address showed only its end).
          value={editing ? address : siteOf(address)}
          onChangeText={setAddress}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          selectTextOnFocus
          autoFocus={initialUrl === null}
          keyboardType="url"
          returnKeyType="go"
          autoCapitalize="none"
          autoCorrect={false}
          onSubmitEditing={submit}
          placeholder={BrowserText.addressHint}
          placeholderTextColor={t.onSurfaceVariant}
          accessibilityLabel={BrowserText.addressHint}
          style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
        />
        <Pressable onPress={() => web.current?.reload()} disabled={source === null} accessibilityRole="button" accessibilityLabel="Reload" style={styles.icon}>
          <Icon name="refresh_rounded" size={24} color={source !== null ? t.onSurface : t.outlineVariant} />
        </Pressable>
      </View>
      {/* One sentence a piece, so a narrow phone breaks the line between them, not before the last word. */}
      <View style={styles.note} accessible accessibilityLabel={BrowserText.sitesNote}>
        {BrowserText.sitesNote.replace('. ', '.\n').split('\n').map((part) => (
          <Text key={part} style={{ color: t.onSurfaceVariant, fontSize: 12, textAlign: 'center' }}>
            {part}{' '}
          </Text>
        ))}
      </View>
      <View style={{ height: 3, backgroundColor: 'transparent' }}>
        {loading && <View style={{ height: 3, width: `${Math.max(progress, 0.05) * 100}%`, backgroundColor: t.primary }} />}
      </View>
      <View style={styles.fill}>
        {source === null ? (
          <View style={[styles.fill, { justifyContent: 'center', padding: space.xl }]}>
            <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', fontSize: 16 }}>{BrowserText.start}</Text>
          </View>
        ) : (
          <WebView
            ref={web}
            source={{ uri: source }}
            javaScriptEnabled
            setSupportMultipleWindows={false}
            originWhitelist={['http://*', 'https://*', 'about:*']}
            onShouldStartLoadWithRequest={(r) => {
              const top = r.isTopFrame !== false;
              const step = browserStep(r.url, top);
              if (step.kind === 'load') return true;
              if (step.kind === 'loadInstead') goInstead(step.url);
              else if (step.kind === 'outside' && top) leaving(step.url);
              return false;
            }}
            onLoadStart={(e) => {
              // The safety net: a whole page that got past the check above (on Android a form's POST does not ask)
              // is stopped and goes to the phone's browser, so this view only ever shows recipe sites.
              const step = browserStep(e.nativeEvent.url, true);
              if (step.kind !== 'load') {
                web.current?.stopLoading();
                if (step.kind === 'outside') leaving(step.url);
                if (step.kind === 'loadInstead') goInstead(step.url);
                else if (e.nativeEvent.canGoBack) web.current?.goBack();
                else setSource(null);
                return;
              }
              page.current++;
              html.current = null;
              setHasRecipe(false);
              setLoading(true);
              setProgress(0);
              setPanel((p) => (p.kind === 'importing' ? p : { kind: 'none' }));
              onNav(e.nativeEvent);
            }}
            onLoadProgress={(e) => setProgress(e.nativeEvent.progress)}
            onLoadEnd={(e) => {
              setLoading(false);
              setProgress(1);
              onNav(e.nativeEvent);
              readPage();
            }}
            onNavigationStateChange={onNav}
            onMessage={(e) => {
              const h = e.nativeEvent.data;
              const mine = page.current;
              html.current = h;
              const w = waiting.current;
              waiting.current = null;
              w?.(h);
              // The check runs after this frame so a long page does not hold up the tap.
              setTimeout(() => {
                let found = false;
                try {
                  found = pageHasRecipe(h, e.nativeEvent.url);
                } catch {
                  found = false;
                }
                if (mine === page.current) setHasRecipe(found);
              }, 0);
            }}
          />
        )}
        {(source !== null || panel.kind === 'outside') && (
          <View style={styles.overlay} pointerEvents="box-none">
            {panel.kind === 'none' ? (
              <Pressable
                onPress={() => void add()}
                disabled={url === null}
                accessibilityRole="button"
                style={[styles.add, { backgroundColor: hasRecipe ? t.primary : t.surfaceContainerHigh, elevation: hasRecipe ? 6 : 2 }]}
              >
                <Text style={{ color: hasRecipe ? t.onPrimary : t.onSurfaceVariant, fontWeight: '700', fontSize: 15 }}>＋ {addLabel ?? BrowserText.add}</Text>
              </Pressable>
            ) : (
              <View style={[styles.card, { backgroundColor: t.surface }]} accessibilityLiveRegion="polite">
                {panel.kind === 'outside' && (
                  <>
                    <Text style={{ color: t.onSurface, fontWeight: '700' }}>{siteOf(panel.url)}</Text>
                    <Text style={{ color: t.onSurface }}>{BrowserText.outside}</Text>
                    <Button
                      label={BrowserText.importIt}
                      onPress={() => {
                        const u = panel.url;
                        keepBrowsing();
                        onImportLink?.(u);
                      }}
                    />
                    <Button
                      label={BrowserText.openOutside}
                      kind="outlined"
                      onPress={() => {
                        const u = panel.url;
                        keepBrowsing();
                        openOutside(u);
                      }}
                    />
                    <Button label={BrowserText.keepBrowsing} kind="outlined" onPress={keepBrowsing} />
                  </>
                )}
                {panel.kind === 'importing' && <Text style={{ color: t.onSurface }}>{BrowserText.reading}</Text>}
                {panel.kind === 'noRecipe' && (
                  <>
                    <Text style={{ color: t.onSurface, fontWeight: '700' }}>{BrowserText.noRecipe}</Text>
                    <Button label={BrowserText.writeIt} kind="outlined" onPress={onWriteOwn} />
                    {onSnap !== null && <Button label={BrowserText.snapIt} kind="outlined" onPress={onSnap} />}
                    <Button label={BrowserText.keepBrowsing} kind="outlined" onPress={keepBrowsing} />
                  </>
                )}
                {panel.kind === 'failed' && (
                  <>
                    <Text style={{ color: t.onSurface }}>{panel.message}</Text>
                    <Button label={BrowserText.writeIt} kind="outlined" onPress={onWriteOwn} />
                    <Button label={BrowserText.keepBrowsing} kind="outlined" onPress={keepBrowsing} />
                  </>
                )}
                {panel.kind === 'saved' && (
                  <>
                    <Text style={{ color: t.onSurface, fontWeight: '700' }}>
                      {BrowserText.saved} <Text style={{ fontWeight: '400' }}>{panel.said !== '' ? panel.said : BrowserText.savedText}</Text>
                    </Text>
                    {panel.id !== null && (
                      <Button
                        label={BrowserText.openRecipe}
                        onPress={() => {
                          const id = panel.id;
                          keepBrowsing();
                          if (id !== null) onOpenRecipe(id);
                        }}
                      />
                    )}
                    <Button label={BrowserText.keepBrowsing} kind="outlined" onPress={keepBrowsing} />
                  </>
                )}
              </View>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

/** A page that is not on a recipe site: the phone's browser (or, for tel: and mailto:, its phone and email apps). */
function openOutside(u: string): void {
  void Linking.openURL(u).catch(() => {});
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  note: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', paddingHorizontal: space.md, paddingBottom: 4 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.xs, gap: 2 },
  icon: { padding: space.sm },
  input: { flex: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 8, fontSize: 15 },
  overlay: { position: 'absolute', left: space.lg, right: space.lg, bottom: space.lg, alignItems: 'center' },
  add: { borderRadius: 999, paddingHorizontal: 24, minHeight: 48, justifyContent: 'center' },
  card: { alignSelf: 'stretch', borderRadius: 16, padding: space.md, gap: space.sm, elevation: 6 },
});
