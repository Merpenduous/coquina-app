// Meal trains (Flutter features/mealtrain: meal_train_common, list, create, detail, claim_sheet, edit_sheet, summary).
// Same words and rules as Flutter. Trains that belong to none of the person's groups (signed out, no groups yet) live
// under "On this phone", whose id has the local prefix, so the repository never syncs them.
//
// Not here yet: the day-before / morning-of reminders (notifications come with background jobs).
import {
  MealTrainLogic,
  MutableStateFlow,
  MealTrainRepository,
  LocalDate,
  mealTrain,
  type Claim,
  type ClaimKind,
  type ClaimResult,
  type DataContainer,
  type Group,
  type GroupMember,
  type GroupsRepository,
  type MealTrain,
  type MealTrainSlot,
  type Recipe,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Modal, Pressable, ScrollView, Share, StyleSheet, Switch, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { BackBar, Button, Chip } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { useLeaveGuard } from '../shellBar';
import { NO_DELIVERY, type DeliveryInfo, type MealTrainDeliveryRemote } from '../../services/mealTrainDelivery';
import { mealTrainReminders, notificationPermission } from '../../services/notifications';
import { navBarInset, radius, space, useTheme } from '../theme';
import { Icon } from '../icons';
import { Checkbox } from '../faces';

// ------------------------------------------------------------------------------------------------ common

export const phoneGroupId = `${MealTrainRepository.localGroupPrefix}phone`;
export const phoneGroupName = 'On this phone';
const PAST_DAY = 'That day has passed. Pick an upcoming one?';
const NO_SLOT = "The organizer hasn't opened this day yet.";
const LENGTHS = [7, 14, 21, 28];
/** The longest a train can be stretched to in the edit form (the create form offers up to 4 weeks). */
const MAX_TRAIN_DAYS = 56;

interface TrainGroup {
  readonly id: string;
  readonly name: string;
}

const todayFrom = (ms: number): LocalDate => {
  const d = new Date(ms);
  return LocalDate.of(d.getFullYear(), d.getMonth() + 1, d.getDate());
};
const rangeText = (s: LocalDate, e: LocalDate): string => `${MealTrainLogic.longDay(s)} to ${MealTrainLogic.longDay(e)}`;
const openText = (n: number): string => (n === 0 ? 'All covered' : n === 1 ? '1 day open' : `${n} days open`);
const blank = (s: string): string | null => (s.trim() === '' ? null : s.trim());
const daysBetween = (start: LocalDate, end: LocalDate, skipped: ReadonlySet<number>): LocalDate[] => {
  const out: LocalDate[] = [];
  for (let d = start; !d.isAfter(end); d = d.plusDays(1)) if (!skipped.has(d.toEpochDay())) out.push(d);
  return out;
};

/** Kotlin `firstName`: the first word of a name, or "Someone". */
export function firstName(name: string): string {
  const t = name.trim();
  const sp = t.indexOf(' ');
  const first = sp < 0 ? t : t.substring(0, sp);
  return first === '' ? 'Someone' : first;
}

/** The groups a train can be listed under / started in: the real groups, plus "On this phone" when there are none or
 * when trains sit outside them. */
export function trainGroups(groups: readonly Group[], trains: readonly MealTrain[]): TrainGroup[] {
  const real = groups.map((g) => ({ id: g.id, name: g.name }));
  const ids = new Set(real.map((g) => g.id));
  const orphans = trains.some((t) => !ids.has(t.groupId));
  return real.length === 0 || orphans ? [...real, { id: phoneGroupId, name: phoneGroupName }] : real;
}

export function trainsFor(group: TrainGroup | null, groups: readonly Group[], trains: readonly MealTrain[]): MealTrain[] {
  if (group === null) return [];
  if (group.id !== phoneGroupId) return trains.filter((t) => t.groupId === group.id);
  const ids = new Set(groups.map((g) => g.id));
  return trains.filter((t) => !ids.has(t.groupId));
}

function Headline({ title, subtitle }: { title: string; subtitle?: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ color: t.primary, fontWeight: '800', letterSpacing: 1.5, fontSize: 14 }}>MEAL TRAIN</Text>
      <Text accessibilityRole="header" style={{ color: t.onSurface, fontSize: 26, fontWeight: '800' }}>
        {title.toUpperCase()}
      </Text>
      {subtitle !== undefined && <Text style={{ color: t.onSurfaceVariant }}>{subtitle}</Text>}
    </View>
  );
}

function Note({ bold, text, warn }: { bold: string; text: string; warn?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.note, { backgroundColor: warn ? t.tertiaryContainer : t.surfaceContainerHigh }]}>
      <Text style={{ color: t.onSurface }}>
        {bold !== '' && <Text style={{ fontWeight: '700' }}>{bold} </Text>}
        {text}
      </Text>
    </View>
  );
}

function Section({ title, right }: { title: string; right?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
      <Text accessibilityRole="header" style={{ color: t.onSurface, fontSize: 17, fontWeight: '700', flex: 1 }}>
        {title}
      </Text>
      {right}
    </View>
  );
}

function Field({ label, value, onChange, error, multiline, numeric, placeholder }: {
  label: string; value: string; onChange: (s: string) => void; error?: string | null; multiline?: boolean; numeric?: boolean; placeholder?: string;
}) {
  const t = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: error ? t.error : t.onSurfaceVariant, fontSize: 13 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        accessibilityLabel={label}
        placeholder={placeholder}
        placeholderTextColor={t.onSurfaceVariant}
        multiline={multiline}
        keyboardType={numeric ? 'number-pad' : 'default'}
        style={[styles.input, multiline && { minHeight: 80, textAlignVertical: 'top' }, { color: t.onSurface, borderColor: error ? t.error : t.outlineVariant, backgroundColor: t.surface }]}
      />
      {error ? <Text style={{ color: t.error, fontSize: 12 }}>{error}</Text> : null}
    </View>
  );
}

function Segmented({ options, selected, onSelect }: { options: readonly string[]; selected: number; onSelect: (i: number) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      {options.map((o, i) => (
        <Chip key={`${o}-${i}`} label={o} selected={i === selected} onPress={() => onSelect(i)} />
      ))}
    </View>
  );
}

function TextLink({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={8} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm }}>
      <Text style={{ color: danger ? t.error : t.primary, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

/** "People in the household": digits only, at most 2. */
const householdDigits = (v: string): string => v.replace(/[^0-9]/g, '').substring(0, 2);

function DayStepper({ label, day, earlier, later, onEarlier, onLater }: {
  label: string; day: LocalDate; earlier: string; later: string; onEarlier: (() => void) | null; onLater: (() => void) | null;
}) {
  const t = useTheme();
  const arrow = (glyph: 'chevron_left_rounded' | 'chevron_right_rounded', desc: string, on: (() => void) | null) => (
    <Pressable onPress={on ?? undefined} disabled={on === null} accessibilityRole="button" accessibilityLabel={desc} accessibilityState={{ disabled: on === null }} style={styles.arrow}>
      <Icon name={glyph} size={30} color={on === null ? t.outlineVariant : t.onSurface} />
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <Text style={{ color: t.onSurface, fontWeight: '600', flex: 1 }}>{label}</Text>
      {arrow('chevron_left_rounded', earlier, onEarlier)}
      <Text style={{ color: t.onSurface, fontSize: 16 }}>{MealTrainLogic.longDay(day)}</Text>
      {arrow('chevron_right_rounded', later, onLater)}
    </View>
  );
}

function TakeoutSwitch({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.onSurface, fontSize: 16 }}>Allow takeout or gift cards</Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{"For people who can't cook that day."}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} accessibilityLabel="Allow takeout or gift cards" />
    </View>
  );
}

type DayCell =
  | { kind: 'OFF' }
  | { kind: 'OPEN' }
  | { kind: 'PICKED' }
  | { kind: 'PASSED' }
  | { kind: 'CLAIMED'; who: string; takeout: boolean; mine: boolean };

/** Month-agnostic week grid (Mon..Sun) over start..end; days outside the range are blank. */
function MealCalendar({ start, end, cell, onTap }: { start: LocalDate; end: LocalDate; cell: (d: LocalDate) => DayCell; onTap?: (d: LocalDate) => void }) {
  const t = useTheme();
  if (end.isBefore(start)) return null;
  const first = start.minusDays(start.dayOfWeek.value - 1);
  const last = end.plusDays(7 - end.dayOfWeek.value);
  const weeks: LocalDate[] = [];
  for (let w = first; !w.isAfter(last); w = w.plusDays(7)) weeks.push(w);
  const colors = (s: DayCell): [string, string, string] => {
    switch (s.kind) {
      case 'OFF': return [t.surfaceContainerHigh, t.onSurfaceVariant, t.surfaceContainerHigh];
      case 'OPEN': return [t.surface, t.primary, t.primary];
      case 'PICKED': return [t.primary, t.onPrimary, t.primary];
      case 'PASSED': return ['transparent', t.onSurfaceVariant, t.outlineVariant];
      case 'CLAIMED': return s.mine ? [t.primary, t.onPrimary, t.primary] : [t.primaryContainer, t.onPrimaryContainer, t.primaryContainer];
    }
  };
  const label = (s: DayCell): string =>
    s.kind === 'OFF' ? '' : s.kind === 'OPEN' ? 'Open' : s.kind === 'PICKED' ? 'Meal' : s.kind === 'PASSED' ? 'Passed' : s.takeout ? 'Takeout' : s.who;
  const describe = (d: LocalDate, s: DayCell): string =>
    MealTrainLogic.longDay(d) +
    (s.kind === 'OFF' ? ', no meal needed' : s.kind === 'OPEN' ? ', open' : s.kind === 'PICKED' ? ', meal needed' : s.kind === 'PASSED' ? ', passed'
      : `, ${s.mine ? 'you' : s.who}${s.takeout ? ', takeout' : ''}`);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <Text key={i} style={{ flex: 1, textAlign: 'center', color: t.onSurfaceVariant, fontSize: 12, fontWeight: '700' }}>{d}</Text>
        ))}
      </View>
      {weeks.map((w) => (
        <View key={w.toEpochDay()} style={{ flexDirection: 'row', gap: 4 }}>
          {[0, 1, 2, 3, 4, 5, 6].map((i) => {
            const day = w.plusDays(i);
            if (day.isBefore(start) || day.isAfter(end)) return <View key={i} style={{ flex: 1, aspectRatio: 0.82 }} />;
            const s = cell(day);
            const [bg, fg, border] = colors(s);
            const tappable = onTap !== undefined && s.kind !== 'PASSED';
            return (
              <Pressable
                key={i}
                disabled={!tappable}
                onPress={() => onTap?.(day)}
                accessibilityRole={tappable ? 'button' : undefined}
                accessibilityLabel={describe(day, s)}
                accessibilityState={tappable ? { selected: s.kind !== 'OFF' } : undefined}
                style={{ flex: 1, aspectRatio: 0.82, backgroundColor: bg, borderColor: border, borderWidth: 1, borderRadius: 10, paddingVertical: 4, paddingHorizontal: 2, alignItems: 'center', justifyContent: 'space-between' }}
              >
                <Text style={{ color: fg, fontWeight: '700' }}>{day.dayOfMonth}</Text>
                <Text numberOfLines={1} style={{ color: fg, fontSize: 9.5 }}>{label(s)}</Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function useTrains(data: DataContainer): MealTrain[] {
  return useObserved<MealTrain[]>((cb) => data.mealTrains.observeAll(cb), [], [data]);
}

function useSlots(data: DataContainer, trainId: string): MealTrainSlot[] {
  return useObserved<MealTrainSlot[]>((cb) => data.mealTrains.observeSlots(trainId, cb), [], [data, trainId]);
}

/** A train row: undefined until the first answer, so screens never flash "removed". */
function useTrain(data: DataContainer, trainId: string): MealTrain | null | undefined {
  return useObserved<MealTrain | null | undefined>((cb) => data.mealTrains.observe(trainId, cb), undefined, [data, trainId]);
}

function NotReady({ loading }: { loading: boolean }) {
  const t = useTheme();
  return loading ? (
    <Text style={{ color: t.onSurfaceVariant, padding: space.lg }}>Loading the meal train…</Text>
  ) : (
    <View style={{ padding: space.lg }}>
      <Note bold="Nothing here yet." text="This meal train was removed or hasn't synced to this phone." />
    </View>
  );
}

/** No cloud (no Firebase on this build): no groups, so every train is "On this phone". */
const NO_GROUPS = new MutableStateFlow<readonly Group[]>([]);
function useGroupList(groups: GroupsRepository | null): readonly Group[] {
  return useStateFlow<readonly Group[]>(groups?.groups ?? NO_GROUPS);
}

// ------------------------------------------------------------------------------------------------ Groups tab entry

/** The "Meal trains" part of the Groups tab (signed in or not). */
export function MealTrainsEntry({ data, onOpen }: { data: DataContainer; onOpen: () => void }) {
  const t = useTheme();
  const trains = useTrains(data);
  const text =
    trains.length === 0
      ? 'Organize dinners for someone who needs a hand. Sign in and pick a group to share it; otherwise it stays on this phone.'
      : trains.length === 1
        ? `1 meal train: ${trains[0]!.recipientName}`
        : `${trains.length} meal trains: ${trains.slice(0, 3).map((it) => it.recipientName).join(', ')}`;
  return (
    <View style={{ gap: space.sm, marginTop: space.md }}>
      <Section title="Meal trains" />
      <Text style={{ color: t.onSurfaceVariant }}>{text}</Text>
      <Button label={trains.length === 0 ? 'Start a meal train' : 'Meal trains'} onPress={onOpen} />
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ navigation

type MealRoute = { kind: 'LIST' } | { kind: 'CREATE'; groupId: string | null } | { kind: 'DETAIL'; id: string } | { kind: 'SUMMARY'; id: string };

/** List, create, detail and summary, with their own back stack. */
export function MealTrainsFlow({ data, groups, delivery, onClose }: { data: DataContainer; groups: GroupsRepository | null; delivery: MealTrainDeliveryRemote | null; onClose: () => void }) {
  const [stack, setStack] = useState<MealRoute[]>([{ kind: 'LIST' }]);
  const top = stack[stack.length - 1]!;
  const push = (r: MealRoute): void => setStack((s) => [...s, r]);
  const back = (): void => (stack.length <= 1 ? onClose() : setStack((s) => s.slice(0, -1)));
  switch (top.kind) {
    case 'LIST':
      return <MealTrainListScreen data={data} groups={groups} onBack={back} onOpen={(id) => push({ kind: 'DETAIL', id })} onCreate={(g) => push({ kind: 'CREATE', groupId: g })} />;
    case 'CREATE':
      return <MealTrainCreateScreen data={data} groups={groups} groupId={top.groupId} onBack={back} onCreated={(id) => setStack((s) => [...s.slice(0, -1), { kind: 'DETAIL', id }])} />;
    case 'DETAIL':
      return <MealTrainDetailScreen data={data} groups={groups} delivery={delivery} trainId={top.id} onBack={back} onOpenSummary={() => push({ kind: 'SUMMARY', id: top.id })} />;
    case 'SUMMARY':
      return <MealTrainSummaryScreen data={data} trainId={top.id} onBack={back} />;
  }
}

// ------------------------------------------------------------------------------------------------ list

function MealTrainListScreen({ data, groups, onBack, onOpen, onCreate }: {
  data: DataContainer; groups: GroupsRepository | null; onBack: () => void; onOpen: (id: string) => void; onCreate: (groupId: string | null) => void;
}) {
  const t = useTheme();
  const all = useTrains(data);
  const list = useGroupList(groups);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const options = trainGroups(list, all);
  const group = options.find((g) => g.id === selectedId) ?? options[0] ?? null;
  const trains = trainsFor(group, list, all);
  const today = todayFrom(data.clock());
  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title="Meal trains" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        <Headline title="Feed a friend" subtitle="When someone has a new baby, surgery or a hard week, pick the days they need dinner and let the group sign up." />
        {options.length > 1 && <Segmented options={options.map((g) => g.name)} selected={Math.max(0, options.indexOf(group!))} onSelect={(i) => setSelectedId(options[i]!.id)} />}
        <Button label="Start a meal train" onPress={() => onCreate(group?.id ?? null)} />
        {trains.length === 0 && (
          <Note bold="No meal trains yet." text={group?.id === phoneGroupId ? 'Trains you start here are saved on this phone.' : `Trains you start are shared with ${group?.name ?? 'the group'}.`} />
        )}
        {trains.map((tr) => (
          <TrainRow key={tr.id} data={data} train={tr} today={today} onPress={() => onOpen(tr.id)} />
        ))}
      </ScrollView>
    </View>
  );
}

function TrainRow({ data, train, today, onPress }: { data: DataContainer; train: MealTrain; today: LocalDate; onPress: () => void }) {
  const t = useTheme();
  const slots = useSlots(data, train.id);
  const open = MealTrainLogic.upcomingOpenDays(train, slots, today).length;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={[styles.card, { backgroundColor: t.surfaceContainerLow, borderColor: t.outlineVariant, flexDirection: 'row', alignItems: 'center' }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.onSurface, fontWeight: '700', fontSize: 16 }}>{train.recipientName}</Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{rangeText(train.start, train.end)}</Text>
        <Text style={{ color: open > 0 ? t.primary : t.onSurfaceVariant, fontSize: 13, fontWeight: '600' }}>{openText(open)}</Text>
      </View>
      <Icon name="chevron_right_rounded" size={26} color={t.onSurfaceVariant} />
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------ create

function MealTrainCreateScreen({ data, groups, groupId, onBack, onCreated }: {
  data: DataContainer; groups: GroupsRepository | null; groupId: string | null; onBack: () => void; onCreated: (id: string) => void;
}) {
  const t = useTheme();
  const all = useTrains(data);
  const list = useGroupList(groups);
  const today = useMemo(() => todayFrom(data.clock()), [data]);
  const [chosenId, setChosenId] = useState<string | null>(groupId);
  const [recipient, setRecipient] = useState('');
  const [address, setAddress] = useState('');
  const [window, setWindow] = useState('');
  const [household, setHousehold] = useState('');
  const [allergies, setAllergies] = useState('');
  const [notes, setNotes] = useState('');
  const [takeoutOk, setTakeoutOk] = useState(false);
  const [startDay, setStartDay] = useState(() => today.plusDays(1).toEpochDay());
  const [lengthIndex, setLengthIndex] = useState(0);
  /** Days that do NOT need a meal (everything in range is picked until tapped off). */
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);

  let options = trainGroups(list, all);
  if (groupId === phoneGroupId && !options.some((g) => g.id === phoneGroupId)) options = [...options, { id: phoneGroupId, name: phoneGroupName }];
  const chosen = options.find((g) => g.id === chosenId) ?? options[0] ?? null;
  const start = LocalDate.ofEpochDay(startDay);
  const end = start.plusDays(LENGTHS[lengthIndex]! - 1);
  const picked = daysBetween(start, end, skipped);
  const typed = [recipient, household, allergies, address, notes].some((s) => s.trim() !== '');

  const confirmDiscard = (then: () => void): void =>
    Alert.alert('Discard this meal train?', 'What you typed is not saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: then },
    ]);
  const leave = (): void => {
    if (!typed || saving) return onBack();
    confirmDiscard(onBack);
  };
  // A tab pressed asks the same as Back.
  useLeaveGuard(typed && !saving ? confirmDiscard : null);
  const save = (): void => {
    if (recipient.trim() === '' || picked.length === 0) return setShowErrors(true);
    setSaving(true);
    const n = Number.parseInt(household, 10);
    const id = data.mealTrains.create(
      mealTrain('', chosen?.id ?? phoneGroupId, '', recipient.trim(), start, end, {
        takeoutOk,
        householdSize: Number.isNaN(n) ? null : n,
        allergies: blank(allergies),
        address: blank(address),
        dropoffWindow: blank(window),
        dropoffNotes: blank(notes),
      }),
      picked,
    );
    onCreated(id);
  };
  const toggle = (d: LocalDate): void =>
    setSkipped((s) => {
      const next = new Set(s);
      const k = d.toEpochDay();
      if (!next.delete(k)) next.add(k);
      return next;
    });

  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title="New meal train" onBack={leave} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Headline title="Who needs meals?" />
        {options.length > 1 && (
          <>
            <Text style={{ color: t.onSurface, fontWeight: '600' }}>Group</Text>
            <Segmented options={options.map((g) => g.name)} selected={Math.max(0, options.indexOf(chosen!))} onSelect={(i) => setChosenId(options[i]!.id)} />
          </>
        )}
        <Field label="Recipient (e.g. the Parker family)" value={recipient} onChange={setRecipient} error={showErrors && recipient.trim() === '' ? 'Who are the meals for?' : null} />
        <Field label="People in the household" value={household} onChange={(v) => setHousehold(householdDigits(v))} numeric />
        <Field label="Allergies and dislikes" value={allergies} onChange={setAllergies} />
        <Section title="Private details" />
        <Note bold="Only you and the people who sign up see these." text="The summary for the family never includes them." />
        <Field label="Address" value={address} onChange={setAddress} />
        <Field label="Drop-off window (e.g. 5-6 pm)" value={window} onChange={setWindow} />
        <Field label="Drop-off notes" value={notes} onChange={setNotes} multiline placeholder="Cooler on the porch, please don't knock" />
        <Section title="Dates" />
        <DayStepper label="Starts" day={start} earlier="Start a day earlier" later="Start a day later" onEarlier={start.isAfter(today) ? () => setStartDay(startDay - 1) : null} onLater={() => setStartDay(startDay + 1)} />
        <Segmented options={LENGTHS.map((l) => `${l / 7} wk`)} selected={lengthIndex} onSelect={setLengthIndex} />
        <Text style={{ color: showErrors && picked.length === 0 ? t.error : t.onSurfaceVariant, fontSize: 13 }}>{"Tap the days that don't need a meal."}</Text>
        <MealCalendar start={start} end={end} cell={(d) => (skipped.has(d.toEpochDay()) ? { kind: 'OFF' } : { kind: 'PICKED' })} onTap={toggle} />
        <Text style={{ color: t.primary, fontWeight: '600' }}>{picked.length} meal days</Text>
        <TakeoutSwitch value={takeoutOk} onChange={setTakeoutOk} />
        <Button label="Start the meal train" onPress={() => !saving && save()} />
      </ScrollView>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ detail

function MealTrainDetailScreen({ data, groups, delivery, trainId, onBack, onOpenSummary }: {
  data: DataContainer; groups: GroupsRepository | null; delivery: MealTrainDeliveryRemote | null; trainId: string; onBack: () => void; onOpenSummary: () => void;
}) {
  const t = useTheme();
  const repo = data.mealTrains;
  useStateFlow(data.auth.signedInUser); // identity can change while the screen shows
  const train = useTrain(data, trainId);
  const slots = useSlots(data, trainId);
  const [message, setMessage] = useState<string | null>(null);
  const askedNotifications = useRef(false);
  const [claimDay, setClaimDay] = useState<LocalDate | null>(null);
  const [sheetMessage, setSheetMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  if (train === undefined || train === null) {
    return (
      <View style={[styles.fill, { backgroundColor: t.surface }]}>
        <BackBar title="Meal train" onBack={onBack} />
        <NotReady loading={train === undefined} />
      </View>
    );
  }
  const myIds = repo.myIds();
  const isOrganizer = myIds.has(train.organizerUid);
  const canSeePrivate = repo.canSeePrivate(train, slots);
  const today = todayFrom(data.clock());
  const needed = MealTrainLogic.neededDays(train, slots);
  const neededKeys = new Set(needed.map((d) => d.toEpochDay()));
  const byDay = new Map(slots.map((s) => [s.day.toEpochDay(), s] as const));
  const openUpcoming = MealTrainLogic.upcomingOpenDays(train, slots, today);
  const facts = [
    train.householdSize !== null ? `Cooking for ${train.householdSize}` : null,
    train.allergies !== null ? `Allergies / dislikes: ${train.allergies}` : null,
    train.takeoutOk ? 'Takeout or gift cards welcome' : null,
  ].filter((f): f is string => f !== null);
  const dayRows = [...needed].sort((a, b) => a.compareTo(b));

  const openClaim = (d: LocalDate): void => {
    setMessage(null);
    setSheetMessage(null);
    setClaimDay(d);
  };
  const claim = (day: LocalDate, dish: string, kind: ClaimKind, recipeId: string | null, note: string | null, addToList: boolean): void => {
    const r: ClaimResult = repo.claim(trainId, day, dish, kind, { recipeId, note });
    const close = (m: string | null): void => {
      setClaimDay(null);
      setMessage(m);
    };
    switch (r.kind) {
      case 'Claimed': {
        close(null);
        if (addToList && recipeId !== null) {
          const recipe = data.recipes.get(recipeId);
          if (recipe !== null) data.grocery.addRecipe(recipe);
        }
        // Flutter: the first claim on this screen asks for notifications, then schedules the reminders either way.
        if (!askedNotifications.current) {
          askedNotifications.current = true;
          notificationPermission.request().catch(() => {});
        }
        mealTrainReminders.schedule(train, r.slot);
        break;
      }
      case 'AlreadyClaimed': return close(`${r.by} just took that day. Pick another one?`);
      case 'NotNeeded': return close('That day no longer needs a meal.');
      case 'PastDay': return close(PAST_DAY);
      case 'OutsideRange': return close('That day is outside this meal train.');
      case 'TakeoutNotAllowed': return setSheetMessage('This meal train asks for home-cooked meals.');
      case 'MissingDish': return setSheetMessage("Say what you're bringing.");
      case 'NoSlot': return close(NO_SLOT);
    }
  };
  const confirmRelease = (d: LocalDate): void =>
    Alert.alert(`Give up ${MealTrainLogic.longDay(d)}?`, 'The day opens up for someone else, and its reminders are cancelled.', [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Give it up',
        onPress: () => {
          const slotId = byDay.get(d.toEpochDay())?.id;
          if (repo.unclaim(trainId, d) && slotId !== undefined) mealTrainReminders.cancel(slotId);
        },
      },
    ]);
  const confirmEnd = (): void =>
    Alert.alert('End this meal train?', 'It is removed for everyone, with its sign-ups and reminders.', [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'End it',
        style: 'destructive',
        onPress: () => {
          const ids = slots.map((s) => s.id);
          if (repo.delete(trainId)) {
            ids.forEach((id) => mealTrainReminders.cancel(id));
            onBack();
          } else setMessage('Only the organizer can end this meal train.');
        },
      },
    ]);

  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title="Meal train" onBack={onBack} right={<TextLink label="Share" onPress={onOpenSummary} />} />
      <ScrollView contentContainerStyle={styles.body}>
        <Headline title={`For ${train.recipientName}`} subtitle={rangeText(train.start, train.end)} />
        {facts.map((f) => (
          <Text key={f} style={{ color: t.onSurface }}>{f}</Text>
        ))}
        {canSeePrivate ? (
          <View style={[styles.card, { backgroundColor: t.surfaceContainerLow, borderColor: t.outlineVariant, gap: 4 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Icon name="home_rounded" size={20} color={t.onSurface} /><Text style={{ color: t.onSurface, fontWeight: '700' }}>Drop-off (private)</Text></View>
            <Text style={{ color: t.onSurface }}>Address: {train.address ?? 'not given yet'}</Text>
            <Text style={{ color: t.onSurface }}>Window: {train.dropoffWindow ?? 'any time'}</Text>
            {train.dropoffNotes !== null && <Text style={{ color: t.onSurface }}>Notes: {train.dropoffNotes}</Text>}
          </View>
        ) : (
          <Note bold="Address and drop-off details" text="are shared with you once you sign up for a day." />
        )}
        {delivery !== null && train.groupId !== phoneGroupId && !train.groupId.startsWith(MealTrainRepository.localGroupPrefix) && (
          <DeliveryPart remote={delivery} train={train} dayRows={dayRows} byDay={byDay} myIds={myIds} isOrganizer={isOrganizer} canSeePrivate={canSeePrivate} members={groups?.group(train.groupId)?.members ?? []} />
        )}
        {message !== null && <Note bold="" text={message} warn />}
        <Section title="Calendar" right={<Text style={{ color: t.primary, fontWeight: '600' }}>{openText(openUpcoming.length)}</Text>} />
        <MealCalendar
          start={train.start}
          end={train.end}
          cell={(d) => {
            const c: Claim | null = byDay.get(d.toEpochDay())?.claim ?? null;
            if (!neededKeys.has(d.toEpochDay())) return { kind: 'OFF' };
            if (c === null && d.isBefore(today)) return { kind: 'PASSED' };
            if (c === null) return { kind: 'OPEN' };
            return { kind: 'CLAIMED', who: firstName(c.volunteerName), takeout: c.kind === 'TAKEOUT', mine: myIds.has(c.volunteerUid) };
          }}
          onTap={(d) => {
            setMessage(null);
            if (neededKeys.has(d.toEpochDay()) && (byDay.get(d.toEpochDay())?.claim ?? null) === null && !d.isBefore(today)) openClaim(d);
          }}
        />
        <Section title="Who's bringing what" />
        {dayRows.length === 0 && <Text style={{ color: t.onSurface }}>No meal days picked.</Text>}
        {dayRows.map((d) => {
          const slot = byDay.get(d.toEpochDay()) ?? null;
          const c = slot?.claim ?? null;
          const past = d.isBefore(today);
          const mine = c !== null && myIds.has(c.volunteerUid);
          const canRelease = slot !== null && [...myIds].some((it) => MealTrainLogic.canUnclaim(train, slot, it));
          return (
            <View key={d.toEpochDay()} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: space.sm }}>
              <Text style={{ color: t.onSurface, fontWeight: '700', flex: 9 }}>{MealTrainLogic.longDay(d)}</Text>
              <View style={{ flex: 16 }}>
                {c === null ? (
                  <Text style={{ color: past ? t.onSurfaceVariant : t.primary }}>{past ? 'Passed' : 'Open'}</Text>
                ) : (
                  <>
                    <Text style={{ color: t.onSurface }}>{`${mine ? 'You' : firstName(c.volunteerName)}: ${c.dishTitle}`}</Text>
                    {c.kind === 'TAKEOUT' && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Takeout / gift card</Text>}
                  </>
                )}
              </View>
              {c === null && !past ? <TextLink label="Bring a meal" onPress={() => openClaim(d)} /> : c !== null && canRelease ? <TextLink label={mine ? "Can't make it" : 'Free up'} onPress={() => confirmRelease(d)} /> : null}
            </View>
          );
        })}
        {isOrganizer && (
          <>
            <Section title="Organiser" />
            <Text style={{ color: t.onSurface }}>
              {openUpcoming.length === 0 ? 'Every upcoming day is covered.' : `Still open: ${openUpcoming.map((d) => MealTrainLogic.longDay(d)).join(', ')}`}
            </Text>
            <Button label="Edit details" kind="outlined" onPress={() => setEditing(true)} />
            {openUpcoming.length > 0 && (
              <Button label="Nudge the group" kind="outlined" onPress={() => void Share.share({ title: `Meal train for ${train.recipientName}`, message: MealTrainLogic.nudgeText(train, slots, today) })} />
            )}
            <TextLink label="End this meal train" danger onPress={confirmEnd} />
          </>
        )}
        <Button label="Share summary for the family" onPress={onOpenSummary} />
      </ScrollView>
      <Modal visible={claimDay !== null} animationType="slide" transparent onRequestClose={() => setClaimDay(null)}>
        {claimDay !== null && (
          <Sheet onClose={() => setClaimDay(null)}>
            <ClaimSheet data={data} train={train} slots={slots} day={claimDay} message={sheetMessage} onClaim={(dish, kind, rid, note, add) => claim(claimDay, dish, kind, rid, note, add)} />
          </Sheet>
        )}
      </Modal>
      <Modal visible={editing} animationType="slide" transparent onRequestClose={() => setEditing(false)}>
        {editing && (
          <Sheet onClose={() => setEditing(false)}>
            <EditSheet data={data} train={train} slots={slots} today={today} onDone={(saved) => {
              setEditing(false);
              if (saved) setMessage(null);
            }} />
          </Sheet>
        )}
      </Modal>
    </View>
  );
}

function Sheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
      <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" />
      <View style={{ maxHeight: '90%', backgroundColor: t.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: space.md, paddingBottom: navBarInset }}>
        {children}
      </View>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ when and where

/** A small form in a sheet: a title, some fields, Cancel / Save. */
function FormModal({ title, fields, onSave, onClose }: {
  title: string; fields: readonly { key: string; label: string; value: string; multiline?: boolean; placeholder?: string }[];
  onSave: (values: Record<string, string>) => void; onClose: () => void;
}) {
  const t = useTheme();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, f.value])));
  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <Sheet onClose={onClose}>
        <ScrollView contentContainerStyle={[styles.body, { paddingHorizontal: space.xl }]} keyboardShouldPersistTaps="handled">
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>{title}</Text>
          {fields.map((f) => (
            <Field key={f.key} label={f.label} value={values[f.key] ?? ''} multiline={f.multiline} placeholder={f.placeholder} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />
          ))}
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Button label="Cancel" kind="outlined" onPress={onClose} />
            </View>
            <View style={{ flex: 1 }}>
              <Button label="Save" onPress={() => onSave(values)} />
            </View>
          </View>
        </ScrollView>
      </Sheet>
    </Modal>
  );
}

/** The "When and where" card, the organizer's recipient picker, and the day notes (Flutter delivery_section.dart). */
function DeliveryPart({ remote, train, dayRows, byDay, myIds, isOrganizer, canSeePrivate, members }: {
  remote: MealTrainDeliveryRemote; train: MealTrain; dayRows: readonly LocalDate[]; byDay: ReadonlyMap<number, MealTrainSlot>;
  myIds: ReadonlySet<string>; isOrganizer: boolean; canSeePrivate: boolean; members: readonly GroupMember[];
}) {
  const t = useTheme();
  const [info, setInfo] = useState<DeliveryInfo>(NO_DELIVERY);
  const [form, setForm] = useState<'DETAILS' | 'RECIPIENT' | { slotId: string; day: string } | null>(null);
  useEffect(() => remote.listen(train.groupId, train.id, setInfo), [remote, train.groupId, train.id]);
  const isRecipient = info.recipientUid !== null && myIds.has(info.recipientUid);
  if (!isOrganizer && !isRecipient && !canSeePrivate && Object.keys(info.dayNotes).length === 0) return null;
  const recipientName = members.find((m) => m.uid === info.recipientUid)?.name ?? null;
  const g = train.groupId;
  return (
    <View style={{ gap: space.sm }}>
      {(isOrganizer || isRecipient || canSeePrivate) && (
        <View style={[styles.card, { backgroundColor: t.surfaceContainerLow, borderColor: t.outlineVariant, gap: 4 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}><Icon name="local_shipping_rounded" size={20} color={t.onSurface} /><Text style={{ color: t.onSurface, fontWeight: '700' }}>When and where</Text></View>
            {(isOrganizer || isRecipient) && <TextLink label="Edit" onPress={() => setForm('DETAILS')} />}
          </View>
          <Text style={{ color: t.onSurface }}>When: {info.window ?? 'not given yet'}</Text>
          <Text style={{ color: t.onSurface }}>Where: {info.address ?? 'not given yet'}</Text>
          {info.notes !== null && <Text style={{ color: t.onSurface }}>Notes: {info.notes}</Text>}
          {isOrganizer ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13, flex: 1 }}>
                {recipientName === null
                  ? 'Add the person you are cooking for to the group, then pick them so they can add the when and where.'
                  : `Meals are for ${recipientName}. They can edit this too.`}
              </Text>
              <TextLink label={recipientName === null ? 'Pick' : 'Change'} onPress={() => setForm('RECIPIENT')} />
            </View>
          ) : isRecipient ? (
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13, marginTop: 4 }}>These meals are for you. Add when and where to drop them off, and a note on any day.</Text>
          ) : null}
        </View>
      )}
      {dayRows.map((d) => {
        const slot = byDay.get(d.toEpochDay());
        if (slot === undefined) return null;
        const note = info.dayNotes[slot.id] ?? null;
        if (note === null && !isRecipient && !isOrganizer) return null;
        return (
          <View key={`note-${slot.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Icon name="sticky_note_2_outlined" size={22} color={t.onSurfaceVariant} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface }}>{MealTrainLogic.longDay(d)}</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{note ?? 'No delivery note'}</Text>
            </View>
            {(isRecipient || isOrganizer) && <TextLink label={note === null ? 'Add note' : 'Edit'} onPress={() => setForm({ slotId: slot.id, day: MealTrainLogic.longDay(d) })} />}
          </View>
        );
      })}
      {form === 'DETAILS' && (
        <FormModal
          title="When and where"
          fields={[
            { key: 'window', label: 'When', value: info.window ?? '', placeholder: 'Weekdays 5 to 6 pm' },
            { key: 'address', label: 'Where (address)', value: info.address ?? '' },
            { key: 'notes', label: 'Notes', value: info.notes ?? '', multiline: true, placeholder: 'Leave it in the cooler by the door' },
          ]}
          onClose={() => setForm(null)}
          onSave={(v) => {
            setForm(null);
            void remote.saveDetails(g, train.id, { address: v.address ?? '', window: v.window ?? '', notes: v.notes ?? '' }).catch(() => {});
          }}
        />
      )}
      {form !== null && typeof form === 'object' && (
        <FormModal
          title={`Note for ${form.day}`}
          fields={[{ key: 'note', label: 'Note', value: info.dayNotes[form.slotId] ?? '', multiline: true, placeholder: 'Back door after 6 tonight' }]}
          onClose={() => setForm(null)}
          onSave={(v) => {
            const slotId = form.slotId;
            setForm(null);
            void remote.setDayNote(g, train.id, slotId, v.note ?? '').catch(() => {});
          }}
        />
      )}
      {form === 'RECIPIENT' && (
        <Modal visible animationType="slide" transparent onRequestClose={() => setForm(null)}>
          <Sheet onClose={() => setForm(null)}>
            <ScrollView contentContainerStyle={[styles.body, { paddingHorizontal: space.xl }]}>
              <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>Who are the meals for?</Text>
              {[...members.map((m) => ({ uid: m.uid as string | null, name: m.name })), { uid: null, name: 'Not in the group' }].map((m) => (
                <Pressable
                  key={m.uid ?? '-'}
                  accessibilityRole="button"
                  onPress={() => {
                    setForm(null);
                    void remote.setRecipient(g, train.id, m.uid).catch(() => {});
                  }}
                  style={{ minHeight: 48, justifyContent: 'center' }}
                >
                  <Text style={{ color: t.onSurface, fontSize: 16 }}>{m.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </Sheet>
        </Modal>
      )}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ claim sheet

function ClaimSheet({ data, train, slots, day, message, onClaim }: {
  data: DataContainer; train: MealTrain; slots: readonly MealTrainSlot[]; day: LocalDate; message: string | null;
  onClaim: (dish: string, kind: ClaimKind, recipeId: string | null, note: string | null, addToList: boolean) => void;
}) {
  const t = useTheme();
  const recipes = useObserved<Recipe[]>((cb) => data.recipes.observeAll(cb), [], [data]);
  const [mode, setMode] = useState(0);
  const [dish, setDish] = useState('');
  const [recipeId, setRecipeId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [addToList, setAddToList] = useState(true);
  const kind: ClaimKind = mode === 1 && train.takeoutOk ? 'TAKEOUT' : 'MEAL';
  const warnings = kind === 'MEAL' ? MealTrainLogic.duplicateWarnings(slots, dish, day) : [];
  const query = dish.trim().toLowerCase();
  const matching = recipes.filter((r) => query === '' || r.title.toLowerCase().includes(query) || r.id === recipeId);
  const suggestions = [...matching.filter((r) => r.favorite), ...matching.filter((r) => !r.favorite)].slice(0, 8);
  return (
    <ScrollView contentContainerStyle={[styles.body, { paddingHorizontal: space.xl }]} keyboardShouldPersistTaps="handled">
      <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>Bring a meal on {MealTrainLogic.longDay(day)}</Text>
      {train.allergies !== null && <Note bold="Allergies / dislikes:" text={train.allergies} warn />}
      {train.takeoutOk && <Segmented options={['Cook a meal', 'Takeout / gift card']} selected={mode} onSelect={setMode} />}
      {kind === 'MEAL' ? (
        <>
          <Field
            label="What are you bringing?"
            value={dish}
            onChange={(it) => {
              setDish(it);
              if (recipeId !== null && !recipes.some((r) => r.id === recipeId && r.title === it)) setRecipeId(null);
            }}
          />
          {suggestions.length > 0 && (
            <>
              <Text style={{ color: t.onSurface, fontWeight: '600' }}>From your recipes</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                {suggestions.map((r) => (
                  <Chip
                    key={r.id}
                    label={r.title}
                    selected={r.id === recipeId}
                    onPress={() => {
                      if (recipeId === r.id) setRecipeId(null);
                      else {
                        setRecipeId(r.id);
                        setDish(r.title);
                      }
                    }}
                  />
                ))}
              </View>
            </>
          )}
          {warnings.map((w) => (
            <Note key={w.day.toEpochDay()} bold="Heads up:" text={`${w.title} already on ${MealTrainLogic.shortDay(w.day)}. Maybe something different?`} warn />
          ))}
          {recipeId !== null && (
            <Pressable onPress={() => setAddToList(!addToList)} accessibilityRole="checkbox" accessibilityState={{ checked: addToList }} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: space.sm }}>
              <Checkbox checked={addToList} />
              <Text style={{ color: t.onSurface, flex: 1 }}>Add ingredients to my grocery list</Text>
            </Pressable>
          )}
        </>
      ) : (
        <Field label="Gift card or restaurant (optional)" value={dish} onChange={setDish} />
      )}
      <Field label="Note for the organiser (optional)" value={note} onChange={setNote} />
      {message !== null && <Note bold="" text={message} warn />}
      <Button
        label="Sign me up"
        onPress={() => {
          if (kind === 'MEAL' && dish.trim() === '') return;
          onClaim(dish.trim(), kind, kind === 'MEAL' ? recipeId : null, note.trim() === '' ? null : note, addToList);
        }}
      />
    </ScrollView>
  );
}

// ------------------------------------------------------------------------------------------------ edit sheet

function EditSheet({ data, train, slots, today, onDone }: { data: DataContainer; train: MealTrain; slots: readonly MealTrainSlot[]; today: LocalDate; onDone: (saved: boolean) => void }) {
  const t = useTheme();
  const repo = data.mealTrains;
  const [recipient, setRecipient] = useState(train.recipientName);
  const [household, setHousehold] = useState(train.householdSize?.toString() ?? '');
  const [allergies, setAllergies] = useState(train.allergies ?? '');
  const [address, setAddress] = useState(train.address ?? '');
  const [window, setWindow] = useState(train.dropoffWindow ?? '');
  const [notes, setNotes] = useState(train.dropoffNotes ?? '');
  const [takeoutOk, setTakeoutOk] = useState(train.takeoutOk);
  const [start, setStart] = useState(train.start);
  const [end, setEnd] = useState(train.end);
  /** Days in the range that do NOT need a meal; a day newly in range needs one until tapped off. */
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(() => {
    const needed = new Set(MealTrainLogic.neededDays(train, slots).map((d) => d.toEpochDay()));
    const s = new Set<number>();
    for (let d = train.start; !d.isAfter(train.end); d = d.plusDays(1)) if (!needed.has(d.toEpochDay())) s.add(d.toEpochDay());
    return s;
  });
  const [message, setMessage] = useState<string | null>(null);
  const byDay = new Map(slots.map((s) => [s.day.toEpochDay(), s] as const));
  const myIds = repo.myIds();
  const days = daysBetween(start, end, skipped);
  const length = end.toEpochDay() - start.toEpochDay() + 1;
  const earliest = train.start.isBefore(today) ? train.start : today;

  const save = (releaseClaimed = false): void => {
    if (recipient.trim() === '') return setMessage('Who are the meals for?');
    if (days.length === 0) return setMessage('Pick at least one day that needs a meal.');
    setMessage(null);
    const n = Number.parseInt(household, 10);
    const edited: MealTrain = {
      ...train,
      recipientName: recipient.trim(),
      start,
      end,
      takeoutOk,
      householdSize: Number.isNaN(n) ? null : n,
      allergies: blank(allergies),
      address: blank(address),
      dropoffWindow: blank(window),
      dropoffNotes: blank(notes),
    };
    const r = repo.updateDetails(train.id, edited, days, releaseClaimed);
    switch (r.kind) {
      case 'Saved':
        r.removedSlotIds.forEach((id) => mealTrainReminders.cancel(id));
        return onDone(true);
      case 'NeedsConfirm': return askAboutClaimed(r.claimed);
      case 'NotAllowed': return setMessage('Only the organizer can change this meal train.');
      case 'Missing': return setMessage("This meal train was removed or hasn't synced to this phone.");
      case 'NoName': return setMessage('Who are the meals for?');
      case 'NoDays': return setMessage('Pick at least one day that needs a meal.');
    }
  };
  const askAboutClaimed = (claimed: readonly MealTrainSlot[]): void => {
    const n = claimed.length;
    const list = claimed
      .map((s) => `${MealTrainLogic.longDay(s.day)}: ${firstName(s.claim!.volunteerName)}, ${s.claim!.dishTitle === '' ? MealTrainLogic.takeoutLabel : s.claim!.dishTitle}`)
      .join('\n');
    Alert.alert(
      n === 1 ? 'Someone signed up for that day' : `${n} days have sign-ups`,
      `${list}\n\nRemoving ${n === 1 ? 'it cancels that sign-up' : 'them cancels those sign-ups'}. Nothing changes until you choose.`,
      [
        {
          text: 'Keep them',
          onPress: () => {
            // The claimed days go back into the dates (the range grows to hold them).
            let s = start;
            let e = end;
            const next = new Set(skipped);
            for (const c of claimed) {
              if (c.day.isBefore(s)) s = c.day;
              if (c.day.isAfter(e)) e = c.day;
              next.delete(c.day.toEpochDay());
            }
            setStart(s);
            setEnd(e);
            setSkipped(next);
            setMessage(n === 1 ? 'The signed-up day stays.' : 'The signed-up days stay.');
          },
        },
        { text: n === 1 ? 'Remove it' : 'Remove them', style: 'destructive', onPress: () => save(true) },
      ],
    );
  };
  const moveStart = (d: LocalDate): void => {
    setStart(d);
    let e = end;
    if (e.isBefore(d)) e = d;
    if (e.toEpochDay() - d.toEpochDay() >= MAX_TRAIN_DAYS) e = d.plusDays(MAX_TRAIN_DAYS - 1);
    setEnd(e);
  };
  const toggle = (d: LocalDate): void =>
    setSkipped((s) => {
      const next = new Set(s);
      const k = d.toEpochDay();
      if (!next.delete(k)) next.add(k);
      return next;
    });

  return (
    <ScrollView contentContainerStyle={[styles.body, { paddingHorizontal: space.xl }]} keyboardShouldPersistTaps="handled">
      <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>Edit details</Text>
      <Field label="Recipient (e.g. the Parker family)" value={recipient} onChange={setRecipient} error={recipient.trim() === '' ? 'Who are the meals for?' : null} />
      <Field label="People in the household" value={household} onChange={(v) => setHousehold(householdDigits(v))} numeric />
      <Field label="Allergies and dislikes" value={allergies} onChange={setAllergies} />
      <Section title="Private details" />
      <Field label="Address" value={address} onChange={setAddress} />
      <Field label="Drop-off window (e.g. 5-6 pm)" value={window} onChange={setWindow} />
      <Field label="Drop-off notes" value={notes} onChange={setNotes} multiline />
      <Section title="Dates" />
      <DayStepper label="Starts" day={start} earlier="Start a day earlier" later="Start a day later" onEarlier={start.isAfter(earliest) ? () => moveStart(start.minusDays(1)) : null} onLater={start.isBefore(end) ? () => moveStart(start.plusDays(1)) : null} />
      <DayStepper label="Ends" day={end} earlier="End a day earlier" later="End a day later" onEarlier={end.isAfter(start) ? () => setEnd(end.minusDays(1)) : null} onLater={length < MAX_TRAIN_DAYS ? () => setEnd(end.plusDays(1)) : null} />
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{"Tap the days that don't need a meal. Days someone signed up for show their name."}</Text>
      <MealCalendar
        start={start}
        end={end}
        cell={(d) => {
          const c = byDay.get(d.toEpochDay())?.claim ?? null;
          if (skipped.has(d.toEpochDay())) return { kind: 'OFF' };
          if (c !== null) return { kind: 'CLAIMED', who: firstName(c.volunteerName), takeout: c.kind === 'TAKEOUT', mine: myIds.has(c.volunteerUid) };
          return { kind: 'PICKED' };
        }}
        onTap={toggle}
      />
      <Text style={{ color: t.primary, fontWeight: '600' }}>{days.length} meal days</Text>
      <TakeoutSwitch value={takeoutOk} onChange={setTakeoutOk} />
      {message !== null && <Note bold="" text={message} warn />}
      <View style={{ flexDirection: 'row', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <Button label="Cancel" kind="outlined" onPress={() => onDone(false)} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Save changes" onPress={() => save()} />
        </View>
      </View>
    </ScrollView>
  );
}

// ------------------------------------------------------------------------------------------------ summary

function MealTrainSummaryScreen({ data, trainId, onBack }: { data: DataContainer; trainId: string; onBack: () => void }) {
  const t = useTheme();
  const train = useTrain(data, trainId);
  const slots = useSlots(data, trainId);
  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title="Summary" onBack={onBack} />
      {train === undefined || train === null ? (
        <NotReady loading={train === undefined} />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          <Headline title="For the family" subtitle={`Send this to ${train.recipientName} so they know who's coming.`} />
          <View style={[styles.card, { backgroundColor: t.surfaceContainerLow, borderColor: t.outlineVariant }]}>
            <Text selectable style={{ color: t.onSurface }}>{MealTrainLogic.recipientSummary(train, slots)}</Text>
          </View>
          <Note bold="Private details stay private." text="No address, drop-off window or phone numbers are included." />
          <Button label="Share summary" onPress={() => void Share.share({ title: `Meals for ${train.recipientName}`, message: MealTrainLogic.recipientSummary(train, slots) })} />
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  note: { borderRadius: radius.md, padding: space.md },
  card: { borderRadius: radius.md, borderWidth: 1, padding: space.md },
  input: { borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  arrow: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
