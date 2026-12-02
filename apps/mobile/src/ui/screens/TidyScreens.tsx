// Tidy up (Flutter features/tidy tidy_up_screen.dart, local_tidy_screen.dart, local_tidy_controller.dart): the
// Advanced features (Tidy everything, Organize, Clean up; AiTidyScreens.tsx), the free tools that run on this phone
// (Find duplicates, Tidy pantry) and the recent changes, each with Undo.
// Tidy pantry (Todd 2026-12-02: "make the app's Tidy up include the full pantry clean-up") opens Clean up pantry, as on
// the website: the same preview as Pantry > Clean up pantry (PantryCleanUpSheet, core planPantryCleanUp) on the pantry
// the Pantry tab shows, applied by core tidy/tidyPantry.ts. It used to merge the same item listed twice and nothing else.
import {
  applyPantryCleanUpOn,
  DuplicateFinder,
  duplicateGroupKey,
  MutableStateFlow,
  PantryCleanUpWords,
  shownPantry,
  TidyUpWords,
  type AiGateway,
  type AiQuota,
  type ApplyResult,
  type BoxTidy,
  type BoxTidyState,
  type DataContainer,
  type DuplicateGroup,
  type PantryCleanUpApplied,
  type PantryItem,
  type TidyUpOption,
  type Recipe,
  type UndoBatch,
  type UndoResult,
} from '@coquina/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useObserved, useStateFlow } from '../hooks';
import { Text } from '../typography';
import { BackBar, Button, RecipeTile } from '../components';
import { radius, space, useTheme } from '../theme';

import { Icon } from '../icons';
import { PantryCleanUpSheet } from '../PantryCleanUpSheet';

export type TidyTool = 'DUPLICATES' | 'ORGANIZE' | 'CLEAN_UP' | 'EVERYTHING';

/** Flutter tidy_parts.dart undoText. */
export function undoText(r: UndoResult): string {
  if (r.leftAlone === 0) return 'Everything is back as it was.';
  if (r.restored === 0) return 'It was changed again since, so it was left as it is now.';
  return `Put back what hadn't changed since. ${r.leftAlone} left as they are now.`;
}

interface LastAction {
  readonly text: string;
  readonly result: ApplyResult;
  readonly undone: UndoResult | null;
  /** "Merge all" writes one batch per group: result holds the first, these the rest, so one Undo puts all back. */
  readonly moreBatchIds: readonly string[];
}

function Card({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>{children}</View>;
}

function Note({ bold, text }: { bold: string; text: string }) {
  const t = useTheme();
  return (
    <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]}>
      <Text style={{ color: t.onSurface }}>
        <Text style={{ fontWeight: '700' }}>{bold}</Text>
        {text === '' ? '' : ` ${text}`}
      </Text>
    </View>
  );
}

function AppliedCard({ last, onUndo }: { last: LastAction; onUndo: () => void }) {
  return (
    <Card>
      <Note bold={last.undone !== null ? 'Undone.' : last.text} text={last.undone === null ? '' : undoText(last.undone)} />
      {last.result.stale.length > 0 && <Note bold="Left alone:" text={`${last.result.stale.join(', ')}. Changed since you looked, so nothing was overwritten.`} />}
      {last.undone === null && last.result.batchId !== null && <Button label="Undo all of it" kind="outlined" onPress={onUndo} />}
    </Card>
  );
}

function Option({ title, body, cost, onPress }: { title: string; body: string; cost: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
      <Text style={{ color: t.onSurface, fontWeight: '600', fontSize: 16 }}>{title}</Text>
      <Text style={{ color: t.onSurfaceVariant }}>{body}</Text>
      <Text style={{ color: t.primary, fontSize: 12 }}>{cost}</Text>
    </Pressable>
  );
}

function WordsOption({ words, onPress }: { words: TidyUpOption; onPress: () => void }) {
  return <Option title={words.title} body={words.body} cost={words.cost} onPress={onPress} />;
}

// ------------------------------------------------------------------------------------------------ Tidy up

/** What a shared box's Tidy up has sent back so far. */
function boxSaved(s: BoxTidyState, name: string): string | null {
  const bits: string[] = [];
  if (s.updated > 0) bits.push(`${s.updated} saved to ${name}`);
  if (s.pending > 0) bits.push(`${s.pending} sent to the family's owner for approval`);
  if (s.failed > 0) bits.push(`${s.failed} couldn't be saved (check the connection, then run it again)`);
  // Todd (2026-12-01): which recipes are done is kept in the box, for every member; say when it wasn't.
  if (s.flagsFailed) bits.push("which recipes are tidied couldn't be saved to the box yet (it tries again)");
  return bits.length === 0 ? null : `${bits.join('; ')}.`;
}

const NO_BOX_STATE = new MutableStateFlow<BoxTidyState>({ stage: 'READY', count: 0, updated: 0, pending: 0, failed: 0, error: null, flagsFailed: false });

/** [box]: Tidy up opened on the family box or a group's box (Todd, 2026-12-01). Its recipes are in [data] (the box's
 * own container); only the advanced features tools are offered there, since Find duplicates merges and deletes and the
 * pantry isn't the box's. */
export function TidyUpScreen({ data, onBack, onOpen, advanced, box = null, ai = null }: { data: DataContainer; onBack: () => void; onOpen: (tool: TidyTool) => void; advanced: boolean; box?: BoxTidy | null; ai?: AiGateway | null }) {
  // Todd 2026-12-02: the prices are the server's (getQuota `costs`: Organize 3 actions per 20 recipes); until it answers,
  // its usual prices.
  const [quota, setQuota] = useState<AiQuota | null>(null);
  useEffect(() => {
    let live = true;
    if (advanced) ai?.remaining().then((q) => live && q !== null && setQuota(q)).catch(() => {});
    return () => {
      live = false;
    };
  }, [ai, advanced]);
  const words = TidyUpWords.forQuota(quota);
  const t = useTheme();
  const boxState = useStateFlow(box?.state ?? NO_BOX_STATE);
  const boxReady = box === null || (boxState.stage === 'READY' && boxState.count > 0);
  const [version, setVersion] = useState(0);
  const [undone, setUndone] = useState<UndoResult | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const undoable = useMemo((): UndoBatch[] => data.tidy.undoable(), [data, version]);
  const undo = (b: UndoBatch): void => {
    setUndone(data.tidy.undo(b.id));
    setVersion(version + 1);
  };
  const dismiss = (ids: ReadonlySet<string> | null): void => {
    data.tidy.dismiss(ids);
    setVersion(version + 1);
  };
  // Tidy pantry = Clean up pantry on the pantry the Pantry tab shows (Me or Family). Never on a box: it has no pantry.
  const shown = useStateFlow(data.pantryPlaces.place).side;
  const pantry = data.pantryPlaces.pantryFor(shown);
  const items = useObserved<PantryItem[]>((cb) => pantry.observe(cb), () => pantry.all(), [pantry]);
  const [cleaning, setCleaning] = useState<{ note?: string } | null>(null);
  const [cleaned, setCleaned] = useState<{ applied: PantryCleanUpApplied; undone: UndoResult | null } | null>(null);
  const applyPantry = (plan: Parameters<typeof applyPantryCleanUpOn>[2], off: ReadonlySet<string>): void => {
    setCleaning(null);
    let r: PantryCleanUpApplied;
    try {
      r = applyPantryCleanUpOn(data, shownPantry(data).side, plan, off);
    } catch {
      setCleaning({ note: "Couldn't save that. Try again." });
      return;
    }
    if (r.stale) {
      setCleaning({ note: PantryCleanUpWords.stale });
      return;
    }
    if (r.changes.length === 0) return;
    setUndone(null);
    setCleaned({ applied: r, undone: null });
    setVersion(version + 1);
  };
  const undoPantry = (): void => {
    if (cleaned === null || cleaned.undone !== null) return;
    setCleaned({ ...cleaned, undone: cleaned.applied.undo() });
    setVersion(version + 1);
  };
  const tidyPantry = (
    <>
      <WordsOption words={TidyUpWords.pantry} onPress={() => setCleaning({})} />
      {cleaned !== null && (
        <Card>
          <Note
            bold={cleaned.undone !== null ? 'Undone.' : PantryCleanUpWords.applied(cleaned.applied.edited + cleaned.applied.merged)}
            text={cleaned.undone === null ? '' : undoText(cleaned.undone)}
          />
          {cleaned.undone === null && <Button label={PantryCleanUpWords.undo} kind="outlined" onPress={undoPantry} />}
        </Card>
      )}
    </>
  );
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={box === null ? 'Tidy up' : `Tidy up ${box.source.name}`} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={{ color: t.onSurface }}>You see every change before it's made, and you can undo it.</Text>
        {box !== null && (
          <Card>
            <Text style={{ color: t.onSurface }}>{box.source.note}</Text>
            {boxState.stage === 'LOADING' ? (
              <View style={styles.row}>
                <ActivityIndicator color={t.primary} />
                <Text style={{ color: t.onSurfaceVariant }}>Reading {box.source.name}…</Text>
              </View>
            ) : boxState.stage === 'FAILED' ? (
              <Text style={{ color: t.error }}>{boxState.error}</Text>
            ) : (
              <Text style={{ color: t.onSurfaceVariant }}>
                {boxState.count === 0 ? 'There are no recipes here you can change.' : `${boxState.count} ${boxState.count === 1 ? 'recipe' : 'recipes'} you can change.`}
              </Text>
            )}
            {boxSaved(boxState, box.source.name) !== null && <Text style={{ color: t.onSurface, fontWeight: '600' }}>{boxSaved(boxState, box.source.name)}</Text>}
          </Card>
        )}
        {box !== null && !advanced && <Text style={{ color: t.onSurfaceVariant }}>Tidy up here uses advanced features. Turn them on in Settings to use it.</Text>}
        {advanced && boxReady && (
          <>
            <Text style={[styles.heading, { color: t.onSurfaceVariant }]} accessibilityRole="header">
              Advanced features
            </Text>
            <WordsOption words={words.everything(box === null)} onPress={() => onOpen('EVERYTHING')} />
            <WordsOption words={words.organize} onPress={() => onOpen('ORGANIZE')} />
            <WordsOption words={words.cleanUp} onPress={() => onOpen('CLEAN_UP')} />
            {/* Directly below Clean up recipes (Todd 2026-12-02), free: it needs no advanced features. */}
            {box === null && tidyPantry}
          </>
        )}
        {box === null && (
          <>
            <Text style={[styles.heading, { color: t.onSurfaceVariant }]} accessibilityRole="header">
              On this phone
            </Text>
            {!(advanced && boxReady) && tidyPantry}
            <WordsOption words={TidyUpWords.duplicates} onPress={() => onOpen('DUPLICATES')} />
          </>
        )}
        {undone !== null && <Note bold="Undone." text={undoText(undone)} />}
        {undoable.length > 0 && (
          <>
            <View style={styles.row}>
              <Text style={[styles.heading, { color: t.onSurfaceVariant, flex: 1 }]} accessibilityRole="header">
                Recent changes
              </Text>
              {undoable.length > 1 && (
                <Pressable onPress={() => dismiss(null)} accessibilityRole="button" hitSlop={8}>
                  <Text style={{ color: t.primary }}>Dismiss all</Text>
                </Pressable>
              )}
            </View>
            {undoable.map((b) => (
              <Card key={b.id}>
                <View style={styles.row}>
                  <Text style={{ color: t.onSurface, flex: 1 }}>{b.label}</Text>
                  <Pressable onPress={() => undo(b)} accessibilityRole="button" hitSlop={8}>
                    <Text style={{ color: t.primary, fontWeight: '600' }}>Undo</Text>
                  </Pressable>
                  <Pressable onPress={() => dismiss(new Set([b.id]))} accessibilityRole="button" accessibilityLabel={`Dismiss ${b.label}`} hitSlop={8}>
                    <Icon name="close_rounded" size={20} color={t.onSurfaceVariant} />
                  </Pressable>
                </View>
              </Card>
            ))}
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Dismissing only hides the change here; it stays made.</Text>
          </>
        )}
      </ScrollView>
      {box === null && cleaning !== null && (
        <PantryCleanUpSheet pantry={items} note={cleaning.note} onClose={() => setCleaning(null)} onApply={applyPantry} />
      )}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ Duplicates

const REASONS: Record<DuplicateGroup['reason'], string> = {
  SAME_SOURCE_URL: 'Same web page',
  SAME_TITLE: 'Same name',
  SIMILAR_TITLE_AND_INGREDIENTS: 'Similar name and ingredients',
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const summary = (r: Recipe): string =>
  [plural(r.ingredients.length, 'ingredient'), plural(r.steps.length, 'step'), ...(r.rating !== null ? [`${r.rating} stars`] : []), ...(r.favorite ? ['favorite'] : []), ...(r.sourceName !== null ? [r.sourceName] : [])].join(' · ');

export function DuplicatesScreen({ data, onBack }: { data: DataContainer; onBack: () => void }) {
  const t = useTheme();
  const [version, setVersion] = useState(0);
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [putAside, setPutAside] = useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = useState<LastAction | null>(null);
  // Every pair of recipes is compared; synchronous here (a box of a few hundred takes well under a second).
  const groups = useMemo(
    () => DuplicateFinder.groups(data.recipes.all(), data.tidy.notDuplicates()).filter((g) => !putAside.has(duplicateGroupKey(g))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, version, putAside],
  );
  const keepOf = (g: DuplicateGroup): Recipe => g.recipes.find((r) => r.id === keep[duplicateGroupKey(g)]) ?? g.recipes[0]!;
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const merge = (g: DuplicateGroup): void => {
    const k = keepOf(g);
    const r = data.tidy.mergeDuplicates(k, g.recipes.filter((x) => x !== k));
    setLast({ text: r.changed > 0 ? `Merged into ${k.title}.` : 'Nothing was merged.', result: r, undone: null, moreBatchIds: [] });
    reload();
  };
  /** "Merge all" (Todd, 2026-11-25): every group on screen into its chosen copy, one Undo for all of them. */
  const mergeAll = (): void => {
    if (groups.length === 0) return;
    let changed = 0;
    let merged = 0;
    const stale: string[] = [];
    const batches: string[] = [];
    for (const g of groups) {
      const k = keepOf(g);
      const r = data.tidy.mergeDuplicates(k, g.recipes.filter((x) => x !== k));
      changed += r.changed;
      stale.push(...r.stale);
      if (r.changed > 0) merged++;
      if (r.batchId !== null) batches.push(r.batchId);
    }
    const text = merged === 0 ? 'Nothing was merged.' : merged === 1 ? 'Merged 1 group of duplicates.' : `Merged ${merged} groups of duplicates.`;
    setLast({ text, result: { changed, stale, batchId: batches[0] ?? null }, undone: null, moreBatchIds: batches.slice(1) });
    reload();
  };
  const undo = (): void => {
    if (last === null || last.result.batchId === null) return;
    // Newest batch first, so a later merge is undone before an earlier one.
    let restored = 0;
    let leftAlone = 0;
    for (const b of [last.result.batchId, ...last.moreBatchIds].reverse()) {
      const u = data.tidy.undo(b);
      restored += u.restored;
      leftAlone += u.leftAlone;
    }
    setLast({ ...last, undone: { restored, leftAlone } });
    reload();
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Duplicates" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        {groups.length > 0 && <Button label={groups.length === 1 ? 'Merge all (1 group)' : `Merge all (${groups.length} groups)`} onPress={mergeAll} />}
        {last !== null && <AppliedCard last={last} onUndo={undo} />}
        <Text style={{ color: t.onSurface }}>
          {groups.length === 0
            ? 'No duplicates found.'
            : "Pick the copy to keep. Merging also keeps every tag, course, note, photo, favorite, rating and cook from the others. Cook history and photos kept only on another phone don't move."}
        </Text>
        {groups.map((g) => {
          const keepId = keepOf(g).id;
          return (
            <Card key={duplicateGroupKey(g)}>
              <Text style={{ color: t.onSurfaceVariant }}>{REASONS[g.reason]}</Text>
              {g.recipes.map((r) => (
                <Pressable
                  key={r.id}
                  onPress={() => setKeep({ ...keep, [duplicateGroupKey(g)]: r.id })}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: r.id === keepId }}
                  style={styles.pick}
                >
                  <Text style={{ color: r.id === keepId ? t.primary : t.onSurfaceVariant, fontSize: 20 }}>{r.id === keepId ? '◉' : '○'}</Text>
                  <RecipeTile recipe={r} size={44} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: t.onSurface, fontWeight: '600' }}>{r.title}</Text>
                    <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{summary(r)}</Text>
                  </View>
                  {r.id === keepId && <Text style={{ color: t.primary }}>Keep</Text>}
                </Pressable>
              ))}
              <Button label="Merge into the one to keep" onPress={() => merge(g)} />
              <Button
                label="Not duplicates"
                kind="outlined"
                onPress={() => {
                  data.tidy.markNotDuplicates(g.recipes);
                  reload();
                }}
              />
              <Pressable onPress={() => setPutAside(new Set([...putAside, duplicateGroupKey(g)]))} accessibilityRole="button" style={styles.textButton}>
                <Text style={{ color: t.primary }}>Keep them all for now</Text>
              </Pressable>
            </Card>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 3 },
  heading: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  card: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.sm },
  note: { borderRadius: radius.md, padding: space.md },
  pick: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56 },
  textButton: { alignSelf: 'center', padding: space.sm },
  footer: { padding: space.lg },
});
