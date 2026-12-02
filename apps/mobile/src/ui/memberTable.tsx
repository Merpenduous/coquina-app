// The members list on Family, a Friend Group and a Cooking Class, with a "Recipes added" column (Todd, 2026-12-02: "In
// the groups page, make a column for # recipes added and have everyone in the group align there"). One row per member:
// the name (it truncates and never pushes the number), then the count in a fixed-width column, right-aligned in
// tabular figures, then the row's actions (Remove, a switch) in a fixed-width slot, so a row without them lines up too.
// When the name would be squeezed (a narrow phone, a big system font) the actions go under the name instead and the
// numbers stay in their column. The website's twin is web/src/views/members.js.
import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { space, useTheme } from './theme';
import { Text } from './typography';

/** The column texts (the count, its heading, Remove) grow with the system font up to this much; names grow freely. */
export const MEMBER_COLUMN_FONT_CAP = 1.4;
/** A Remove link's slot at font scale 1. */
export const MEMBER_REMOVE_WIDTH = 64;
const COUNT_WIDTH = 64;
const GAP = space.md;
const MIN_NAME_WIDTH = 104;

export interface MemberLine {
  uid: string;
  /** The name, with " (you)" where it is you. */
  name: string;
  /** A role in muted words after the name ("· owner", "· started it"); kept when a long name truncates. */
  badge?: string | null;
  /** Remove, a switch; null for none on this row. */
  actions?: ReactNode;
}

export function MemberTable({ members, counts, actionsWidth, inset = space.lg }: {
  members: readonly MemberLine[];
  /** Recipes added per uid (someone absent added none); null when not known, and the column is left out. */
  counts: ReadonlyMap<string, number> | null;
  /** The actions slot's width for a font scale (already capped at MEMBER_COLUMN_FONT_CAP); 0 when no row has any. */
  actionsWidth: (fontScale: number) => number;
  /** The screen's side padding, each side. */
  inset?: number;
}) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const f = Math.min(Math.max(fontScale || 1, 1), MEMBER_COLUMN_FONT_CAP);
  const countW = counts === null ? 0 : Math.ceil(COUNT_WIDTH * f);
  const anyActions = members.some((m) => m.actions != null && m.actions !== false);
  const actionsW = anyActions ? Math.ceil(actionsWidth(f)) : 0;
  const nameRoom = width - inset * 2 - (countW > 0 ? countW + GAP : 0) - (actionsW > 0 ? actionsW + GAP : 0);
  // Too little room for the name beside the actions: the actions go on a line of their own under it.
  const stacked = actionsW > 0 && nameRoom < MIN_NAME_WIDTH * Math.min(fontScale || 1, 1.5);
  const slotW = stacked ? 0 : actionsW;
  return (
    <View>
      {counts !== null && (
        <View style={[styles.row, { minHeight: 0 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={styles.name} />
          <Text
            style={[styles.head, { width: countW, color: t.onSurfaceVariant }]}
            numberOfLines={2}
            maxFontSizeMultiplier={MEMBER_COLUMN_FONT_CAP}
          >
            Recipes added
          </Text>
          {slotW > 0 && <View style={{ width: slotW }} />}
        </View>
      )}
      {members.map((m) => {
        const n = counts?.get(m.uid) ?? 0;
        const hasActions = m.actions != null && m.actions !== false;
        return (
          <View key={m.uid} style={styles.member}>
            <View style={styles.row}>
              <View style={styles.name}>
                <Text style={{ color: t.onSurface, flexShrink: 1 }} numberOfLines={1}>{m.name}</Text>
                {m.badge ? <Text style={[styles.badge, { color: t.onSurfaceVariant }]} numberOfLines={1}>{m.badge.trim()}</Text> : null}
              </View>
              {counts !== null && (
                <Text
                  style={[styles.count, { width: countW, color: t.onSurface }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MEMBER_COLUMN_FONT_CAP}
                  accessibilityLabel={`${n} ${n === 1 ? 'recipe' : 'recipes'} added`}
                >
                  {n}
                </Text>
              )}
              {slotW > 0 && <View style={[styles.actions, { width: slotW }]}>{hasActions ? m.actions : null}</View>}
            </View>
            {stacked && hasActions && <View style={styles.actionsBelow}>{m.actions}</View>}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  member: { paddingVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: GAP, minHeight: 40 },
  name: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' },
  badge: { flexShrink: 0, maxWidth: '55%', marginLeft: 4 },
  head: { fontSize: 12, fontWeight: '700', textAlign: 'right', lineHeight: 15 },
  count: { fontSize: 15, fontWeight: '700', textAlign: 'right', fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: GAP },
  actionsBelow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: GAP, paddingBottom: space.xs },
});
