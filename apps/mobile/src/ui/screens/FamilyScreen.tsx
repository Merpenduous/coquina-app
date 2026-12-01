// Settings > Family (Flutter features/family/family_screen.dart): one meal plan and one grocery list for everyone at
// home. Start or join a family, the switcher between families and "your own plan and list", invite, people, rename,
// the family-wide Advanced features switch, leave; and the "add my plan and list to the family's?" question after
// joining. Same words as Flutter. Todd's change (2026-11-30): the family's owner switches advanced features off or on
// for each other member (services/advancedAccount.ts), and only the owner can remove the owner.
import {
  formatCodeInput,
  EmailInviteText,
  FamilyException,
  Groups,
  FamilyOwners,
  familyInviteShareText,
  familySyncs,
  InviteCodes,
  MutableStateFlow,
  type AuthService,
  type Group,
  type FamilyBox,
  type FamilyInvite,
  type FamilyNotifyDevices,
  type FamilyService,
  type GroupsRepository,
  type SettingsStore,
} from '@coquina/core';
import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, Share, StyleSheet, Switch, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { BackBar, Button } from '../components';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { familyDocs, setMemberAdvanced } from '../../services/advancedAccount';

/** A member's first name, for the short label above their switch ("Todd Clark" -> "Todd"). */
const firstName = (name: string): string => name.trim().split(/\s+/)[0] || name;

const FAMILY_NEEDS_PACK ='Your family shares one plan and one grocery list once anyone in it has an Advanced features pack. Until then everyone keeps their own.';

export function FamilyScreen({ family, auth, notify, familyBox, groups, onBack }: {
  family: FamilyService; auth: AuthService; notify?: { devices: FamilyNotifyDevices; settings: SettingsStore }; familyBox?: FamilyBox;
  /** People in your groups can be invited to the family from inside the app (2026-12-01). */
  groups?: GroupsRepository;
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
  const [email, setEmail] = useState('');
  const [inviteNote, setInviteNote] = useState<string | null>(null);
  const groupList = useStateFlow(groups?.groups ?? NO_GROUPS);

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
          <Note text="Sign in to share a meal plan and a grocery list with your family." />
        ) : (
          <>
            {choices.length > 0 && (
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
                <Text style={{ color: t.onSurfaceVariant }}>{familySyncs(f) ? 'You share one meal plan and one grocery list.' : FAMILY_NEEDS_PACK}</Text>

                <Button label="Invite someone" onPress={() => void act(async () => setInvite(await family.invite()))} />
                {invite !== null && (
                  <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
                    <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700', letterSpacing: 2 }}>{InviteCodes.display(invite.code)}</Text>
                    <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Send this link, or have them enter the code in Coquina (Settings {'>'} Family). It works for 14 days.</Text>
                    <Button label="Share invite" kind="outlined" onPress={() => void Share.share({ message: familyInviteShareText(invite, f.name) })} />
                  </View>
                )}

                {/* 2026-12-01 (tester feedback "Friend invite should come through the app"): the owner invites inside
                    Coquina, from people in their groups or by email; the server never says whether an email has an
                    account. The invitee gets Join / No thanks on their Groups tab. The code above stays the fallback. */}
                {iOwn ? (
                  <View style={{ gap: space.sm }}>
                    <Text style={{ color: t.onSurface, fontWeight: '600' }}>Invite someone in Coquina</Text>
                    {invitablePeople(groupList, f.members.map((m) => m.uid), me).map(([uid, name]) => (
                      <View key={uid} style={styles.memberRow}>
                        <Text style={{ color: t.onSurface, flex: 1 }}>{name}</Text>
                        <Pressable
                          onPress={() => void family.inviteTo(uid).then(() => setInviteNote(`Invited ${name}. They will see it in Groups.`), (e: unknown) => setInviteNote(e instanceof Error ? e.message : "That didn't work. Try again."))}
                          accessibilityRole="button"
                          accessibilityLabel={`Invite ${name}`}
                          hitSlop={8}
                        >
                          <Text style={{ color: t.primary, fontWeight: '600' }}>Invite</Text>
                        </Pressable>
                      </View>
                    ))}
                    <Field label="Their email" value={email} onChange={setEmail} placeholder="name@example.com" />
                    <Button
                      label="Invite by email"
                      kind="outlined"
                      onPress={() => {
                        if (!EmailInviteText.looksLikeEmail(email)) return setInviteNote(EmailInviteText.BAD_EMAIL);
                        const sent = email.trim();
                        void act(async () => {
                          await family.inviteByEmail(sent);
                          setEmail('');
                          setInviteNote(EmailInviteText.sent(sent));
                        });
                      }}
                    />
                    {inviteNote !== null && <Note text={inviteNote} />}
                  </View>
                ) : (
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Only the family&apos;s owner can invite people inside the app. You can still share the code.</Text>
                )}

                <Text style={[styles.h2, { color: t.onSurface }]}>People</Text>
                {f.members.map((m) => (
                  <View key={m.uid} style={styles.memberRow}>
                    <Text style={{ color: t.onSurface, flex: 1 }}>
                      {m.uid === me ? `${m.name} (you)` : m.name}
                      {m.uid === owner ? <Text style={{ color: t.onSurfaceVariant }}> · owner</Text> : null}
                      {!iOwn && m.uid !== owner && offUids.includes(m.uid) ? <Text style={{ color: t.onSurfaceVariant }}> · advanced off</Text> : null}
                    </Text>
                    {/* Todd (2026-12-01): only the owner removes people (leaveFamily refuses anyone else). */}
                    {iOwn && m.uid !== me && (
                      <Pressable
                        onPress={() => confirm(`Remove ${m.name}?`, "They keep their own recipes, plan and list; they just stop sharing the family's.", 'Remove', () => void act(() => family.remove(m.uid)))}
                        accessibilityRole="button"
                        hitSlop={8}
                      >
                        <Text style={{ color: t.error }}>Remove</Text>
                      </Pressable>
                    )}
                    {iOwn && m.uid !== me && (
                      // Todd (2026-12-01): "make it clear that you are toggling off advanced features for the person".
                      // The switch says whose it is, and turning it off asks first, naming them. Todd (2026-12-01): every
                      // switch on this screen sits centred in the same fixed column at the row's end, so they line up.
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
                    )}
                  </View>
                ))}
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
                    {iOwn ? <Switch value={!f.advancedOff} onValueChange={(on) => void act(() => family.setAdvancedOff(!on))} /> : <Text style={{ color: t.onSurfaceVariant }}>{f.advancedOff ? 'Off' : 'On'}</Text>}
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
                                  const n = await familyBox.copyAll((k) => setMessage(`Copying… ${k} so far`));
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

            <Text style={[styles.h2, { color: t.onSurface }]}>{f === null && choices.length === 0 ? 'Start a family' : 'Another family'}</Text>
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
                  setMessage(`You joined ${joined}.`);
                });
              }}
            />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const NO_GROUPS = new MutableStateFlow<readonly Group[]>([]);

/** People in your groups who aren't in the family yet (and not you): [uid, name], by name. */
function invitablePeople(groups: readonly Group[], inFamily: readonly string[], me: string | null): [string, string][] {
  const people = new Map<string, string>();
  for (const g of groups) for (const m of Groups.sortedMembers(g)) if (m.uid !== me && !inFamily.includes(m.uid)) people.set(m.uid, m.name);
  return [...people].sort((a, b) => a[1].toLowerCase().localeCompare(b[1].toLowerCase()));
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
  switchCol: { width: 92, alignItems: 'center', justifyContent: 'center', gap: 2 },
  switchLabel: { fontSize: 11, textAlign: 'center', alignSelf: 'stretch' },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
});
