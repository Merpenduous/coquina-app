// Settings > Family (Flutter features/family/family_screen.dart): one meal plan and one grocery list for everyone at
// home. Start or join a family, the switcher between families and "your own plan and list", invite, people, rename,
// the family-wide Advanced features switch, leave; and the "add my plan and list to the family's?" question after
// joining. Same words as Flutter. Todd's change (2026-11-30): the family's owner switches advanced features off or on
// for each other member (services/advancedAccount.ts), and only the owner can remove the owner.
import {
  formatCodeInput,
  EmailInviteText,
  FamilyException,
  FamilyOwners,
  FriendGroups,
  OwnerTransfer,
  familyInviteShareText,
  FamilySyncStatus,
  InviteCodes,
  MutableStateFlow,
  type AuthService,
  countByAdder,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyInvite,
  type FamilyNotifyDevices,
  type FamilyService,
  type GroupsRepository,
  type SettingsStore,
  SharedMarkKeys,
  type SharedMarks,
} from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Linking, Modal, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { Switch } from '../brandSwitch';
import { Text, TextInput } from '../typography';
import { BackBar, Button } from '../components';
import { SignInButtons } from '../signInButtons';
import { CookbookDialog, familyBoxCookbook, GROUP_COOKBOOK_LABEL } from './CookbookDialog';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { familyDocs, setMemberAdvanced } from '../../services/advancedAccount';
import { MEMBER_COLUMN_FONT_CAP, MEMBER_REMOVE_WIDTH, MemberTable } from '../memberTable';
import { MAKE_OWNER_MENU_WIDTH, MakeOwnerMenu } from '../makeOwnerMenu';
import { makeOwner } from '../../services/groupOwner';

/** A member's first name, for the short label above their switch ("Todd Clark" -> "Todd"). */
const NO_BOX_ITEMS = new MutableStateFlow<readonly FamilyBoxItem[]>([]);
/** Every switch on the screen sits in a column this wide at the row's end. */
const SWITCH_COL_WIDTH = 92;
const firstName = (name: string): string => name.trim().split(/\s+/)[0] || name;

export function FamilyScreen({ family, auth, notify, familyBox, sharedMarks, groups: _groups, startAtFamily = false, onBack }: {
  family: FamilyService; auth: AuthService; notify?: { devices: FamilyNotifyDevices; settings: SettingsStore }; familyBox?: FamilyBox;
  /** Your own marks on family recipes: Copy, then leave keeps them on your copies (2026-12-02). */
  sharedMarks?: SharedMarks;
  /** People in your groups can be invited to the family from inside the app (2026-12-01). */
  groups?: GroupsRepository;
  /** Todd (2026-12-01): opened by tapping the family on the Groups tab, so it starts at the family's name: no list of
   * families to pick from (Settings > Family keeps it, for switching). */
  startAtFamily?: boolean;
  onBack: () => void;
}) {
  const [notifyOn, setNotifyOn] = useState(() => notify?.settings.familyNotifyOn() ?? true);
  const t = useTheme();
  const user = useStateFlow(auth.signedInUser);
  const f = useStateFlow(family.family);
  const choices = useStateFlow(family.choices);
  const docs = useStateFlow(familyDocs);
  const routed = useStateFlow(family.routed);
  const mergeOffer = useStateFlow(family.mergeOffer);
  const pendingCode = useStateFlow(family.pendingCode);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [invite, setInvite] = useState<FamilyInvite | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [cookbook, setCookbook] = useState(false);
  const familyBoxItems = useStateFlow(familyBox?.items ?? NO_BOX_ITEMS);
  const familyBoxCount = familyBoxItems.length;
  // Todd (2026-12-01): "show the number of recipes they added to the group". Family box recipes by who added them; the
  // box list has only approved ones (waiting ones are separate) and none deleted.
  const memberCounts = useMemo(() => countByAdder(familyBoxItems.map((i) => i.entry.by)), [familyBoxItems]);

  useEffect(() => {
    if (pendingCode !== null && user !== null) setCode(family.consumeCode() ?? '');
  }, [pendingCode, user, family]);

  // The question after joining, while the person had a plan or list of their own.
  useEffect(() => {
    if (!mergeOffer) return;
    Alert.alert(
      "Add my plan and list to the family's?",
      "Add your meal plan and grocery list to the family's? If you keep them for later, they come back when you leave the family.",
      [
        { text: 'Keep for later', style: 'cancel', onPress: () => family.keepForLater() },
        { text: 'Add them', onPress: () => void family.mergeMine() },
      ],
      { cancelable: true, onDismiss: () => family.keepForLater() },
    );
  }, [mergeOffer, family]);

  const act = async (run: () => Promise<unknown>, done?: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await run();
      if (done !== undefined) setMessage(done);
    } catch (e) {
      setMessage(e instanceof FamilyException || e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const confirm = (title: string, body: string, button: string, go: () => void): void =>
    Alert.alert(title, body, [
      { text: 'Cancel', style: 'cancel' },
      { text: button, style: 'destructive', onPress: go },
    ]);

  const me = user?.uid ?? null;
  const raw = f !== null ? (docs.get(f.id) ?? null) : null;
  const owner = FamilyOwners.ownerOf(raw);
  const iOwn = owner !== null && owner === me;
  const offUids = FamilyOwners.offUids(raw);
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Family" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={{ color: t.onSurface }}>One meal plan and one grocery list for everyone at home. Everyone keeps their own recipes.</Text>
        {message !== null && <Note text={message} />}
        {user === null ? (
          <>
            <Note text="Sign in to share a meal plan and a grocery list with your family." />
            <SignInButtons auth={auth} />
          </>
        ) : (
          <>
            {choices.length > 0 && !(startAtFamily && f !== null) && (
              <>
                <Text style={[styles.h2, { color: t.onSurface }]}>Your families</Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                  {routed === null && f === null ? 'Showing your own plan and list. Tap a family to share its plan and list again.' : 'Tap a family to show its plan and list. You stay in all of them.'}
                </Text>
                {choices.map((c) => (
                  <Pressable key={c.id} onPress={() => void act(() => family.switchTo(c.id))} accessibilityRole="button" style={[styles.card, { backgroundColor: t.surface, borderColor: f?.id === c.id ? t.primary : t.outlineVariant }]}>
                    <Text style={{ color: t.onSurface, fontWeight: '600' }}>{c.name}</Text>
                    {f?.id === c.id && <Text style={{ color: t.primary, fontSize: 13 }}>Showing now</Text>}
                  </Pressable>
                ))}
                <Pressable onPress={() => void act(() => family.switchTo(null))} accessibilityRole="button" style={[styles.card, { backgroundColor: t.surface, borderColor: f === null ? t.primary : t.outlineVariant }]}>
                  <Text style={{ color: t.onSurface, fontWeight: '600' }}>Your own plan and list</Text>
                  {f === null && <Text style={{ color: t.primary, fontSize: 13 }}>Showing now</Text>}
                </Pressable>
              </>
            )}

            {f !== null && (
              <>
                <Text style={[styles.h2, { color: t.onSurface }]}>Your family</Text>
                <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }}>{f.name}</Text>
                {/* 2026-12-02: the 12-month sync window: the date while it is on, a gentle reminder in its last 30 days,
                    and when it has paused, that nothing was deleted and any pack turns it back on. */}
                {(() => {
                  const n = FamilySyncStatus.note(f);
                  if (n.kind === 'none') return <Text style={{ color: t.onSurfaceVariant }}>You share one meal plan and one grocery list.</Text>;
                  if (n.kind === 'on') return <Text style={{ color: t.onSurfaceVariant }}>{`You share one meal plan and one grocery list. ${n.text}`}</Text>;
                  return (
                    <View accessibilityRole="text" style={[styles.card, { backgroundColor: n.kind === 'remind' ? t.tertiaryContainer : t.surfaceContainerLow, borderColor: t.outlineVariant }]}>
                      <Text style={{ color: t.onSurface }}>{n.text}</Text>
                    </View>
                  );
                })()}

                {/* Todd (2026-12-01): one Invite someone button. It asks for their email, makes a code, and lets them send
                    the invite by email or text (the share sheet; on Android it also has Copy). With the owner's email
                    typed in, the in-app invite goes too (inviteByEmail; never says whether that email has an account). */}
                <Button label="Invite someone" onPress={() => setInviting(true)} />
                {/* Groups make cookbooks too (Todd, 2026-12-01): anyone in the family, from the family box or one tag. */}
                {familyBox !== undefined && familyBox.familyId === f.id && familyBoxCount > 0 && (
                  <Button label={GROUP_COOKBOOK_LABEL} kind="outlined" onPress={() => setCookbook(true)} />
                )}
                {cookbook && familyBox !== undefined && <CookbookDialog group={familyBoxCookbook(familyBox, f.name, true)} onClose={() => setCookbook(false)} />}
                {inviting && (
                  <InviteSheet
                    familyName={f.name}
                    iOwn={iOwn}
                    makeInvite={async () => invite ?? (await family.invite().then((i) => (setInvite(i), i)))}
                    sendInApp={(email) => family.inviteByEmail(email)}
                    onClose={(done) => (setInviting(false), done !== null && setMessage(done))}
                  />
                )}

                <Text style={[styles.h2, { color: t.onSurface }]}>People</Text>
                {/* Todd (2026-12-02): the recipes each person added to the family box, in one column everyone lines up
                    in. Only the owner removes people (leaveFamily refuses anyone else). The switch says whose it is,
                    and turning it off asks first, naming them; every switch on this screen sits centred in the same
                    fixed column at the row's end, so they line up (Todd, 2026-12-01). */}
                <MemberTable
                  counts={familyBox !== undefined && familyBox.familyId === f.id ? memberCounts : null}
                  actionsWidth={(sc) => (iOwn ? MAKE_OWNER_MENU_WIDTH + space.md + MEMBER_REMOVE_WIDTH * sc + space.md + SWITCH_COL_WIDTH : 0)}
                  members={f.members.map((m) => ({
                    uid: m.uid,
                    name: m.uid === me ? `${m.name} (you)` : m.name,
                    badge: m.uid === owner ? ' · owner' : !iOwn && offUids.includes(m.uid) ? ' · advanced off' : null,
                    actions: iOwn && m.uid !== me && (
                      <>
                        {/* Todd (2026-12-02): the owner hands the family to someone else (they approve recipes from then on). */}
                        <MakeOwnerMenu kind="family" name={m.name} disabled={busy} onConfirm={() => void act(() => makeOwner('family', f.id, m.uid), OwnerTransfer.done(m.name))} />
                        <Pressable
                          onPress={() => confirm(`Remove ${m.name}?`, "They keep their own recipes, plan and list; they just stop sharing the family's.", 'Remove', () => void act(() => family.remove(m.uid)))}
                          accessibilityRole="button"
                          hitSlop={8}
                        >
                          <Text style={{ color: t.error }} numberOfLines={1} maxFontSizeMultiplier={MEMBER_COLUMN_FONT_CAP}>Remove</Text>
                        </Pressable>
                        <View style={styles.switchCol}>
                          <Text style={[styles.switchLabel, { color: t.onSurfaceVariant }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{offUids.includes(m.uid) ? `Off for ${firstName(m.name)}` : `AI for ${firstName(m.name)}`}</Text>
                          <Switch
                            value={!offUids.includes(m.uid)}
                            disabled={busy}
                            accessibilityLabel={`Advanced features for ${m.name} only`}
                            onValueChange={(on) =>
                              on
                                ? void act(() => setMemberAdvanced(f.id, m.uid, true), `Advanced features are back on for ${m.name}.`)
                                : confirm(
                                    `Turn off advanced features for ${m.name}?`,
                                    `Only ${m.name} is affected: clean up, simplify, organize and the other AI helpers disappear from their phones and the website. Everyone else in the family keeps them. ${m.name} can't turn them back on; you can, here.`,
                                    `Turn off for ${firstName(m.name)}`,
                                    () => void act(() => setMemberAdvanced(f.id, m.uid, false), `Advanced features are off for ${m.name} only.`),
                                  )
                            }
                          />
                        </View>
                      </>
                    ),
                  }))}
                />
                {iOwn && f.members.length > 1 && (
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>As the family&apos;s owner, the switch beside a name turns advanced features off for that one person only. They can&apos;t turn them back on themselves. To turn them off for everyone, use Advanced features for the whole family below.</Text>
                )}

                {notify !== undefined && (
                  <View style={styles.memberRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: t.onSurface, fontWeight: '600' }}>Tell me when someone adds to the list</Text>
                      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>One notification per shopping-list update</Text>
                    </View>
                    <View style={styles.switchCol}>
                      <Switch
                        accessibilityLabel="Tell me when someone adds to the list"
                        value={notifyOn}
                        onValueChange={(on) => {
                          setNotifyOn(on);
                          void notify.devices.setOn(on);
                        }}
                      />
                    </View>
                  </View>
                )}

                <View style={styles.memberRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: t.onSurface, fontWeight: '600' }}>Advanced features for the whole family</Text>
                    <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                      {f.advancedOff ? "Off for everyone in the family, you included. Nothing is sent from anyone's phone." : "On. Turning this off hides clean up, simplify, organize and the rest for everyone in the family, you included."}
                      {iOwn ? '' : " Only the family's owner can change this."}
                    </Text>
                  </View>
                  {/* Todd (2026-12-01): only the owner changes people's permissions; others see the state. */}
                  <View style={styles.switchCol}>
                    {iOwn ? <Switch value={!f.advancedOff} onValueChange={(on) => void act(() => family.setAdvancedOff(!on))} accessibilityLabel="Advanced features for the whole family" /> : <Text style={{ color: t.onSurfaceVariant }}>{f.advancedOff ? 'Off' : 'On'}</Text>}
                  </View>
                </View>

                {renaming === null ? (
                  <Button label="Rename" kind="outlined" onPress={() => setRenaming(f.name)} />
                ) : (
                  <View style={{ gap: space.sm }}>
                    <Field label="Family name" value={renaming} onChange={setRenaming} />
                    <Button label="Save" onPress={() => void act(() => family.rename(renaming.trim()).then(() => setRenaming(null)))} />
                  </View>
                )}
                <Button
                  label="Leave the family"
                  kind="outlined"
                  onPress={() =>
                    confirm(
                      `Leave ${f.name}?`,
                      choices.length > 1 ? 'The family keeps its plan and list. One of your other families shows next (pick Just me for your own).' : 'Your own meal plan and grocery list come back. The family keeps its plan and list.',
                      'Leave',
                      () => {
                        // Todd (2026-12-01): one chance to copy the family's recipes into your own box before you go.
                        const count = familyBox !== undefined && familyBox.familyId === f.id ? familyBox.items.value.length : 0;
                        if (familyBox === undefined || count === 0) return void act(() => family.leave(f.id));
                        Alert.alert(
                          'Copy the family recipes first?',
                          `The family box has ${count} ${count === 1 ? 'recipe' : 'recipes'}. Copy them into your own box before you leave? Ones you already have are skipped; photos don't come along. This is your only chance.`,
                          [
                            { text: 'Cancel', style: 'cancel' },
                            { text: 'Just leave', style: 'destructive', onPress: () => void act(() => family.leave(f.id)) },
                            {
                              text: 'Copy, then leave',
                              onPress: () =>
                                void act(async () => {
                                  // Each copy as it stands, with its Tidy up flags and your own marks on it (2026-12-02).
                                  const fid = familyBox.familyId ?? '';
                                  const n = await familyBox.copyAll((k) => setMessage(`Copying… ${k} so far`), (id) => sharedMarks?.marks.value.get(SharedMarkKeys.family(fid, id)) ?? null);
                                  await family.leave(f.id);
                                  setMessage(`Copied ${n} ${n === 1 ? 'recipe' : 'recipes'} into your box, and left the family.`);
                                }),
                            },
                          ],
                        );
                      },
                    )
                  }
                />
              </>
            )}

            {/* Todd (2026-12-01): no "Another family" here once you're in one; a family code joins from the Groups tab. */}
            {f === null && (
              <>
            <Text style={[styles.h2, { color: t.onSurface }]}>Start a family</Text>
            <Field label="Family name" value={name} onChange={setName} placeholder="The Clarks" />
            <Button label="Start a family" onPress={() => name.trim() !== '' && void act(() => family.create(name.trim()).then(() => setName('')), 'Your family is ready. Invite them from the family card.')} />
            <Text style={[styles.h2, { color: t.onSurface }]}>Have an invite code?</Text>
            <Field label="Invite code" value={code} onChange={(v) => setCode(formatCodeInput(v))} placeholder="ABCD-2345" />
            <Button
              label="Join"
              onPress={() => {
                const c = InviteCodes.normalize(code);
                if (c === null) return setMessage("That code doesn't look right.");
                void act(async () => {
                  const joined = await family.join(c);
                  setCode('');
                  setMessage(`You joined ${FriendGroups.nameOf(joined)}.`);
                });
              }}
            />
              </>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}

/** Ask for their email, then send the invite by email (mail app, addressed to them) or by text / any app (share sheet). */
function InviteSheet({ familyName, iOwn, makeInvite, sendInApp, onClose }: {
  familyName: string;
  iOwn: boolean;
  makeInvite: () => Promise<FamilyInvite>;
  sendInApp: (email: string) => Promise<void>;
  onClose: (done: string | null) => void;
}) {
  const t = useTheme();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (how: 'email' | 'share'): Promise<void> => {
    const to = email.trim();
    if (how === 'email' && !EmailInviteText.looksLikeEmail(to)) return setNote(EmailInviteText.BAD_EMAIL);
    if (to !== '' && !EmailInviteText.looksLikeEmail(to)) return setNote(EmailInviteText.BAD_EMAIL);
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const inv = await makeInvite();
      setCode(inv.code);
      // The owner's in-app invite rides along; if it can't go (an older server), the email or text still does.
      if (iOwn && to !== '') await sendInApp(to).catch(() => {});
      const text = familyInviteShareText(inv, familyName);
      if (how === 'email') {
        const url = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(`Join ${familyName} on Coquina`)}&body=${encodeURIComponent(text)}`;
        if (await Linking.canOpenURL(url).catch(() => false)) await Linking.openURL(url);
        else await Share.share({ message: text });
      } else {
        await Share.share({ message: text });
      }
      onClose(to !== '' && iOwn ? EmailInviteText.sent(to) : `Invite code ${InviteCodes.display(inv.code)} sent. It works for 14 days.`);
    } catch (e) {
      setNote(e instanceof Error && e.message ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => onClose(null)}>
      <View style={styles.scrim}>
        <View style={[styles.sheet, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700' }}>Invite someone to {familyName}</Text>
          <Field label="Their email" value={email} onChange={setEmail} placeholder="name@example.com" />
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
            {iOwn ? "If they already use Coquina with this email, they'll also see the invite in the app. " : ''}Sending by text? The email can stay empty.
          </Text>
          {code !== null && (
            <Text selectable style={{ color: t.onSurface, fontSize: 20, fontWeight: '700', letterSpacing: 2 }}>
              {InviteCodes.display(code)}
            </Text>
          )}
          {note !== null && <Note text={note} />}
          <Button label="Send by email" onPress={() => void send('email')} />
          <Button label="Send by text or another app" kind="outlined" onPress={() => void send('share')} />
          <Button label="Cancel" kind="outlined" onPress={() => onClose(null)} />
        </View>
      </View>
    </Modal>
  );
}

function Note({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={[styles.note, { backgroundColor: t.surfaceContainerHigh }]}>
      <Text style={{ color: t.onSurface }}>{text}</Text>
    </View>
  );
}

function Field({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (s: string) => void; placeholder?: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={t.onSurfaceVariant}
        accessibilityLabel={label}
        autoCapitalize={label === 'Invite code' ? 'characters' : label === 'Their email' ? 'none' : 'words'}
        keyboardType={label === 'Their email' ? 'email-address' : 'default'}
        autoCorrect={label !== 'Their email'}
        style={[styles.input, { color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 3 },
  h2: { fontSize: 17, fontWeight: '700', marginTop: space.sm },
  card: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: 4 },
  note: { borderRadius: radius.md, padding: space.md },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 },
  /** One width for every switch on the screen, each centred in it, so the switches form a single column. */
  switchCol: { width: SWITCH_COL_WIDTH, alignItems: 'center', justifyContent: 'center', gap: 2 },
  switchLabel: { fontSize: 11, textAlign: 'center', alignSelf: 'stretch' },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  scrim: { flex: 1, justifyContent: 'center', padding: space.lg, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { borderRadius: radius.lg, padding: space.lg, gap: space.md },
});
