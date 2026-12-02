// The one search + Sort + Filters control every list tab uses (Todd 2026-12-02: "recipes, plan, and pantry should all
// behave identically (just different locations)"). Recipes had it first (LibraryScreen SearchControls: the Filters
// button with its count, the round search box, the Sort button on the count line, the Filters sheet with Clear all);
// it is generalized here so Pantry (its sort pills became the Sort menu, its categories a Filters section) and the
// List (its store pills became the Store button, "Kroger ▾") are the same control in the same place, under the header.
// Words are the core's (misc/listControls.ts), shared with the website's control (web/src/views/list_controls.js).
//
// Accessibility: the Sort and Store menus are radio groups (one choice, checked state read out); the Filters button
// says how many filters are on; a Filters section heading says whether it is open. Reduced motion (the system
// setting): sheets and menus appear without sliding or fading, and the ticks under Recipes' search box don't glide.
import { ControlWords } from '@coquina/core';
import { useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, StyleSheet, View, type ReturnKeyTypeOptions } from 'react-native';
import { Chip } from './components';
import { Icon, type IconName } from './icons';
import { navBarInset, radius, space, useTheme } from './theme';
import { display, Text, TextInput } from './typography';
import { useSheetOpen } from './openSheets';

/** The system's Reduce motion (iOS) / Remove animations (Android) setting, kept up to date. */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then(
      (on) => live && setReduce(on),
      () => {},
    );
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

export interface ControlField {
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly placeholder: string;
  /** The magnifier for a search (default), + for the List's add box. */
  readonly icon?: IconName;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onSubmit?: () => void;
  readonly returnKeyType?: ReturnKeyTypeOptions;
}

/**
 * The control's main row, under the header: [lead] [round text box] [trailing], then whatever sits under it
 * (Recipes' ticks and Have everything, the List's earlier-items offers). lead is the Filters button (Recipes, Pantry)
 * or the Store button (List).
 */
export function ListControls({ lead, field, trailing, children }: { lead?: ReactNode; field: ControlField; trailing?: ReactNode; children?: ReactNode }) {
  const t = useTheme();
  return (
    <>
      <View style={styles.row}>
        {lead}
        <View style={{ flex: 1, justifyContent: 'center' }}>
          <View style={styles.fieldIcon} pointerEvents="none">
            <Icon name={field.icon ?? 'search_rounded'} size={22} color={t.onSurfaceVariant} />
          </View>
          <TextInput
            value={field.value}
            onChangeText={field.onChange}
            onFocus={field.onFocus}
            onBlur={field.onBlur}
            onSubmitEditing={field.onSubmit}
            placeholder={field.placeholder}
            placeholderTextColor={t.onSurfaceVariant}
            accessibilityLabel={field.placeholder}
            style={[styles.field, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
            returnKeyType={field.returnKeyType ?? 'search'}
          />
        </View>
        {trailing}
      </View>
      {children}
    </>
  );
}

/** The square Filters button: the tune icon, filled with a count badge while any filter is on. */
export function FiltersButton({ count, onPress }: { count: number; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={ControlWords.filtersButton(count)}
      style={[styles.square, { borderColor: count > 0 ? t.primary : t.outline, backgroundColor: count > 0 ? t.primaryContainer : 'transparent' }]}
    >
      <Icon name="tune_rounded" size={24} color={count > 0 ? t.onPrimaryContainer : t.onSurfaceVariant} />
      {count > 0 && (
        <View style={[styles.badge, { backgroundColor: t.primary }]}>
          <Text style={{ color: t.onPrimary, fontSize: 11, fontWeight: '800' }}>{count}</Text>
        </View>
      )}
    </Pressable>
  );
}

/** A choice shown on the button itself ("Kroger ▾"), in the Filters button's place: the List's Store. */
export function ChoiceButton({ icon, label, a11y, onPress }: { icon: IconName; label: string; a11y: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={a11y} style={[styles.choice, { borderColor: t.primary, backgroundColor: t.primaryContainer }]}>
      <Icon name={icon} size={20} color={t.onPrimaryContainer} />
      <Text style={{ color: t.onPrimaryContainer, fontWeight: '700', fontSize: 15, flexShrink: 1 }} numberOfLines={1}>
        {label}
      </Text>
      <Icon name="arrow_drop_down_rounded" size={22} color={t.onPrimaryContainer} />
    </Pressable>
  );
}

/** The line under the control: how many are showing, the Sort button (when the tab sorts), then the tab's own buttons. */
export function CountLine({ text, sort, tight = false, children }: { text: string; sort?: { short: string; label: string; onPress: () => void } | null; tight?: boolean; children?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={[styles.countLine, tight && { gap: space.sm }]}>
      <Text style={{ color: t.onSurfaceVariant, flex: 1 }} numberOfLines={1}>
        {text}
      </Text>
      {/* Todd's ask (2026-11-30): a real button for the sort, which opens the choices instead of cycling them. */}
      {sort != null && (
        <Pressable onPress={sort.onPress} accessibilityRole="button" accessibilityLabel={ControlWords.sortButton(sort.label)} hitSlop={8} style={styles.sortButton}>
          <Icon name="swap_vert_rounded" size={18} color={t.primary} />
          <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={1}>
            {sort.short}
          </Text>
        </Pressable>
      )}
      {children}
    </View>
  );
}

export interface ChoiceOption<T> {
  readonly value: T;
  readonly label: string;
  /** A small button at the row's end (the Store menu's "rename, move or delete"). */
  readonly more?: { readonly label: string; readonly onPress: () => void };
}

/**
 * One choice from a short list over a scrim (the Sort menu, the Store menu): a radio group, the current one ticked.
 * Picking closes it. [footer]: a last row that is an action, not a choice (the Store menu's "New store…").
 */
export function ChoiceMenu<T>({
  visible,
  title,
  options,
  selected,
  onPick,
  onClose,
  footer,
}: {
  visible: boolean;
  title: string;
  options: readonly ChoiceOption<T>[];
  selected: T;
  onPick: (v: T) => void;
  onClose: () => void;
  footer?: { label: string; onPress: () => void };
}) {
  const t = useTheme();
  const reduce = useReduceMotion();
  useSheetOpen(visible);
  return (
    <Modal visible={visible} transparent animationType={reduce ? 'none' : 'fade'} onRequestClose={onClose}>
      <Pressable style={styles.menuScrim} onPress={onClose} accessibilityLabel="Close">
        <Pressable style={[styles.menu, { backgroundColor: t.surface }]} onPress={() => {}}>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 14, paddingHorizontal: space.lg, paddingVertical: space.sm }} accessibilityRole="header">
            {title}
          </Text>
          <ScrollView style={{ maxHeight: 420, flexGrow: 0 }}>
            <View accessibilityRole="radiogroup" accessibilityLabel={title}>
              {options.map((o) => {
                const on = o.value === selected;
                return (
                  <View key={o.label} style={[styles.menuRow, { backgroundColor: on ? t.surfaceContainer : 'transparent' }]}>
                    <Pressable
                      onPress={() => {
                        onPick(o.value);
                        onClose();
                      }}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: on }}
                      style={({ pressed }) => [styles.menuItem, pressed && { backgroundColor: t.surfaceContainer }]}
                    >
                      <View style={{ width: 24 }}>{on && <Icon name="check_rounded" size={22} color={t.primary} />}</View>
                      <Text style={{ color: t.onSurface, fontSize: 17, fontWeight: on ? '700' : '400', flex: 1 }}>{o.label}</Text>
                    </Pressable>
                    {o.more !== undefined && (
                      <Pressable onPress={o.more.onPress} accessibilityRole="button" accessibilityLabel={o.more.label} hitSlop={4} style={styles.menuMore}>
                        <Icon name="more_vert_rounded" size={22} color={t.onSurfaceVariant} />
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </View>
          </ScrollView>
          {footer !== undefined && (
            <Pressable onPress={footer.onPress} accessibilityRole="button" style={({ pressed }) => [styles.menuItem, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.outlineVariant }, pressed && { backgroundColor: t.surfaceContainer }]}>
              <View style={{ width: 24 }}>
                <Icon name="add_rounded" size={22} color={t.primary} />
              </View>
              <Text style={{ color: t.primary, fontSize: 17, fontWeight: '700' }}>{footer.label}</Text>
            </Pressable>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** The Filters sheet: FILTERS and Clear all at the top, the sections, and the button that says how many match. */
export function FilterSheet({ visible, onClose, onClearAll, showLabel, children }: { visible: boolean; onClose: () => void; onClearAll: () => void; showLabel: string; children: ReactNode }) {
  const t = useTheme();
  const reduce = useReduceMotion();
  useSheetOpen(visible);
  return (
    <Modal visible={visible} animationType={reduce ? 'none' : 'slide'} transparent onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { backgroundColor: t.surface }]}>
        <View style={styles.sheetHead}>
          <Text style={[display.sheetTitle, { color: t.onSurface, flex: 1 }]} accessibilityRole="header">
            {ControlWords.filters.toUpperCase()}
          </Text>
          <Pressable onPress={onClearAll} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: t.primary, fontWeight: '700', fontSize: 16 }}>{ControlWords.clearAll}</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.lg }}>{children}</ScrollView>
        <View style={{ padding: space.lg }}>
          <Pressable onPress={onClose} accessibilityRole="button" style={[styles.showButton, { backgroundColor: t.primary }]}>
            <Text style={{ color: t.onPrimary, fontWeight: '800', fontSize: 17 }}>{showLabel}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** Which Filters sections are folded shut: every one open unless listed shut (Recipes folds Ingredient and Tags). */
export function useFolds(shut: readonly string[] = []): { isOpen: (title: string) => boolean; toggle: (title: string) => void } {
  const [open, setOpen] = useState<Record<string, boolean>>(() => Object.fromEntries(shut.map((s) => [s, false])));
  const isOpen = (title: string): boolean => open[title] ?? true;
  return { isOpen, toggle: (title) => setOpen({ ...open, [title]: !isOpen(title) }) };
}

/** A Filters section: its heading folds it open or shut; shut, it still says how many of its choices are on. */
export function FilterSection({ title, on, open, onToggle, children }: { title: string; on: number; open: boolean; onToggle: () => void; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ gap: space.sm, marginTop: space.lg }}>
      <Pressable onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={ControlWords.sectionLabel(title, on)} style={styles.sectionHead}>
        <Text style={[display.section, { color: t.onSurface, flex: 1 }]}>{ControlWords.sectionHead(title, on)}</Text>
        <Icon name={open ? 'expand_less_rounded' : 'expand_more_rounded'} size={26} color={t.onSurfaceVariant} />
      </Pressable>
      {open && children}
    </View>
  );
}

export interface FilterChipChoice {
  readonly key: string;
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}

/** A section's chips, or the words for when it has none. */
export function FilterChips({ chips, empty }: { chips: readonly FilterChipChoice[]; empty?: string }) {
  const t = useTheme();
  if (chips.length === 0 && empty !== undefined) return <Text style={{ color: t.onSurfaceVariant }}>{empty}</Text>;
  return (
    <View style={styles.wrap}>
      {chips.map((c) => (
        <Chip key={c.key} label={c.label} selected={c.selected} onPress={c.onPress} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm, gap: space.sm },
  fieldIcon: { position: 'absolute', left: space.md + 2, top: 0, bottom: 0, justifyContent: 'center', zIndex: 1 },
  field: { borderRadius: 999, paddingLeft: 44, paddingRight: space.md, height: 46, paddingVertical: 0, fontSize: 17 },
  square: { width: 46, height: 46, borderWidth: 1.5, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -6, right: -6, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  choice: { height: 46, maxWidth: '45%', borderWidth: 1.5, borderRadius: 12, paddingLeft: space.sm, paddingRight: 2, flexDirection: 'row', alignItems: 'center', gap: 4 },
  countLine: { paddingHorizontal: space.lg, paddingBottom: space.sm, flexDirection: 'row', alignItems: 'center', gap: space.lg },
  sortButton: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  menuScrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)', alignItems: 'center', justifyContent: 'center', padding: space.xl },
  menu: { minWidth: 260, maxWidth: 360, borderRadius: radius.md, paddingVertical: space.sm, elevation: 8 },
  menuRow: { flexDirection: 'row', alignItems: 'center' },
  menuItem: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 48 },
  menuMore: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: space.lg, paddingBottom: navBarInset },
  sheetHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg },
  sectionHead: { flexDirection: 'row', alignItems: 'center', minHeight: 32 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  showButton: { borderRadius: 999, height: 52, alignItems: 'center', justifyContent: 'center' },
});
