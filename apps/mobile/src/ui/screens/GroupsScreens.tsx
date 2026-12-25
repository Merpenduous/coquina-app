// Groups (Flutter features/groups: groups_screen, group_detail_screen, group_recipe_screen, group_parts,
// group_vote_row): your groups, create or join one, invites; a group's members, invite code and shared box; one shared
// recipe with the group's votes; and sharing a recipe of yours into a group. Same words as Flutter.
import {
  displayFull,
  familySyncs,
  GroupRecipes,
  Groups,
  InviteCodes,
  IngredientFormatter,
  newId,
  Ratings,
  copyRecipe,
  ContentFilter,
  ContentReports,
  GroupResults,
  countByAdder,
  OwnerTransfer,
  joinAnyCode,
  formatCodeInput,
  MutableStateFlow,
  NO_MARKS,
  SharedMarkKeys,
  type SharedMarks,
  EmailInviteText,
  FamilyException,
  type FamilyInviteTo,
  type JoinedFriendGroup,
  type AccountAgreements,
  type Family,
  type FamilyService,
  type AuthService,
  type Safety,
  type DataContainer,
  type FamilyBox,
  type FamilyBoxItem,
  type Group,
  type GroupInvite,
  type GroupRecipe,
  type GroupResult,
  type GroupsRepository,
  type Recipe,
} from '@coquina/core';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { copyRecipeTo, useCopyOptions } from './CopyTo';
import { CookbookDialog, familyBoxCookbook, groupRecipesCookbook, GROUP_COOKBOOK_LABEL } from './CookbookDialog';
import { Alert, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { BackBar, Button, Chip, Empty, RecipeTile, TabBar } from '../components';
import { confirmBlock, ensureTermsAccepted, ReportModal } from '../safetyUi';
import { useObserved, useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';

import { Icon } from '../icons';
import { Checkbox } from '../faces';
import { MEMBER_COLUMN_FONT_CAP, MEMBER_REMOVE_WIDTH, MemberTable } from '../memberTable';
import { MAKE_OWNER_MENU_WIDTH, MakeOwnerMenu } from '../makeOwnerMenu';
import { makeOwner } from '../../services/groupOwner';
import type { MenuItem } from './RecipeActions';
import type { OthersMarks, SharedRecipeHost } from './RecipeScreen';
import { othersBoxMarks, publishBoxMarks } from '../../services/boxMarksRemote';
import type { FriendGroup, FriendGroupsService } from '../../services/friendGroups';

/** A friend group's chip in Recipes (LibraryScreen) and what Groups asks Recipes to show after a join. */
export const friendBoxId = (fid: string): string => `friends:${fid}`;

/** A shared box, live (the remote listener is attached while a screen shows it). */
export function useGroupRecipes(groups: GroupsRepository, groupId: string | null): GroupRecipe[] {
  const [list, setList] = useState<GroupRecipe[]>(() => (groupId === null ? [] : groups.recipesNow(groupId)));
  useEffect(() => {
    if (groupId === null) return setList([]);
    const sub = groups.observeRecipes(groupId, setList);
    return () => sub.close();
  }, [groups, groupId]);
  return list;
}

const resultText = (r: GroupResult): string | null => (r.kind === 'Ok' ? r.message : r.kind === 'Failed' ? r.message : 'Sign in (Settings) to use groups.');

function Note({ text, warn }: { text: string; warn?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.note, { backgroundColor: warn ? t.tertiaryContainer : t.surfaceContainerHigh }]}>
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
        autoCapitalize={label === 'Invite code' ? 'characters' : label === 'Their email' ? 'none' : 'sentences'}
        keyboardType={label === 'Their email' ? 'email-address' : 'default'}
        autoCorrect={label !== 'Their email'}
        style={[styles.input, { color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
      />
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ the tab

const NO_FAMILY = new MutableStateFlow<Family | null>(null);
const NO_FAMILY_INVITES = new MutableStateFlow<readonly FamilyInviteTo[]>([]);
const NO_FRIENDS = new MutableStateFlow<readonly FriendGroup[]>([]);
const NO_BOX_ITEMS = new MutableStateFlow<readonly FamilyBoxItem[]>([]);

// ------------------------------------------------------------------------------------------------ one friend group

/** A Friend Group (2026-12-01): its recipes are a box in Recipes; here are its invite, members, rename and leave.
 * No advanced-feature switches and no approval queue: nobody limits anyone in a friend group. */
export function FriendGroupScreen({ friendGroups, auth, groupId, onBack, onOpenBox, sharedMarks = null }: {
  friendGroups: FriendGroupsService;
  auth: AuthService;
  groupId: string;
  onBack: () => void;
  /** Your own marks on the box's recipes, carried onto the copies "Copy, then leave" makes. */
  sharedMarks?: SharedMarks | null;
  /** Recipes, showing this group's box. */
  onOpenBox: (boxId: string) => void;
}) {
  const t = useTheme();
  const user = useStateFlow(auth.signedInUser);
  const list = useStateFlow(friendGroups.groups);
  const g = list.find((x) => x.id === groupId) ?? null;
  const [message, setMessage] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cookbook, setCookbook] = useState(false);
  const boxItems = useStateFlow(g?.box.items ?? NO_BOX_ITEMS);
  const boxCount = boxItems.length;
  // Todd (2026-12-01): "show the number of recipes they added to the group". Counted from who added each recipe in the
  // box (already-approved ones; the box has no pending or deleted ones in its list).
  const memberCounts = useMemo(() => countByAdder(boxItems.map((i) => i.entry.by)), [boxItems]);
  if (g === null || user === null) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background }]}>
        <BackBar title="Friend group" onBack={onBack} />
        <Empty title="You're not in this group any more." body="" />
      </View>
    );
  }
  const name = g.family.name;
  const iStarted = g.ownerUid === user.uid;
  const run = async (p: () => Promise<void>, done?: string, after?: () => void): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await p();
      if (done !== undefined) setMessage(done);
      after?.();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const confirm = (title: string, body: string, button: string, go: () => void): void =>
    Alert.alert(title, body, [
      { text: 'Cancel', style: 'cancel' },
      { text: button, style: 'destructive', onPress: go },
    ]);
  const shareText = (c: string): string =>
    `Join "${name}" on Coquina, a recipe box we share: ${InviteCodes.LINK_BASE}${c}\nOr type ${InviteCodes.display(c)} under Groups > Join with a code. It works for 14 days.`;
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={name} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {message !== null && <Note text={message} />}
        <Text style={{ color: t.onSurfaceVariant }}>
          A friend group shares one recipe box. Meal plans and grocery lists stay your own, and everyone keeps their own advanced features.
        </Text>
        <Button label={`See ${name}'s recipes`} onPress={() => onOpenBox(friendBoxId(g.id))} />
        {/* Groups make cookbooks too (Todd, 2026-12-01): anyone in the group, from the whole box or one tag. */}
        {boxCount > 0 && <Button label={GROUP_COOKBOOK_LABEL} kind="outlined" onPress={() => setCookbook(true)} />}
        {cookbook && <CookbookDialog group={familyBoxCookbook(g.box, name, false)} onClose={() => setCookbook(false)} />}

        <Text style={[styles.h2, { color: t.onSurface }]}>Invite people</Text>
        {code !== null && (
          <>
            <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700', letterSpacing: 2 }}>{InviteCodes.display(code)}</Text>
            <Button label="Share invite" kind="outlined" onPress={() => void Share.share({ message: shareText(code) })} />
          </>
        )}
        <Button
          label={code === null ? 'Make an invite' : 'Make a new invite'}
          kind={code === null ? 'filled' : 'outlined'}
          onPress={() => void run(async () => setCode((await friendGroups.invite(g.id)).code))}
        />
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Anyone in the group can invite. Joining never takes anyone out of their family.</Text>
        {/* A tester (2026-11-28): "Friend invite should come through the app". The family and Cooking Class screens and the
            website had it; the owner only, as there (the server refuses anyone else). */}
        {iStarted && (
          <View style={{ gap: space.sm }}>
            <Field label="Their email" value={email} onChange={setEmail} placeholder="name@example.com" />
            <Button
              label="Invite in the app"
              kind="outlined"
              onPress={() => {
                const to = email.trim();
                void run(() => friendGroups.inviteByEmail(g.id, to), EmailInviteText.sent(to), () => setEmail(''));
              }}
            />
          </View>
        )}

        <Text style={[styles.h2, { color: t.onSurface }]}>Members ({g.family.members.length})</Text>
        {/* Todd (2026-12-02): the recipes each member added, in one column every member lines up in. */}
        <MemberTable
          counts={memberCounts}
          actionsWidth={(f) => MAKE_OWNER_MENU_WIDTH + space.md + MEMBER_REMOVE_WIDTH * f}
          members={g.family.members.map((m) => ({
            uid: m.uid,
            name: m.uid === user.uid ? `${m.name} (you)` : m.name,
            badge: m.uid === g.ownerUid ? ' · owner' : null,
            actions: iStarted && m.uid !== user.uid && (
              <>
              {/* Todd (2026-12-02): the owner hands the group to someone else. */}
              <MakeOwnerMenu kind="friends" name={m.name} disabled={busy} onConfirm={() => void run(() => makeOwner('friends', g.id, m.uid), OwnerTransfer.done(m.name))} />
              <Pressable
                onPress={() => confirm(`Remove ${m.name}?`, 'They keep their own account and recipes, and can be invited back later.', 'Remove', () => void run(() => friendGroups.leave(g.id, m.uid), `${m.name} was removed.`))}
                accessibilityRole="button"
                hitSlop={8}
              >
                <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={1} maxFontSizeMultiplier={MEMBER_COLUMN_FONT_CAP}>Remove</Text>
              </Pressable>
              </>
            ),
          }))}
        />

        {renaming !== null ? (
          <View style={{ gap: space.sm }}>
            <Field label="Group name" value={renaming} onChange={setRenaming} />
            <Button
              label="Save"
              onPress={() => {
                const n = renaming.trim();
                if (n === '' || n.length > 60) return setMessage('Give it a name of up to 60 letters.');
                if (ContentFilter.flags(n)) return setMessage(ContentFilter.message);
                void run(() => friendGroups.rename(g.id, n), undefined, () => setRenaming(null));
              }}
            />
          </View>
        ) : (
          <Button label="Rename group" kind="outlined" onPress={() => setRenaming(name)} />
        )}
        <Button
          label={`Leave ${name}`}
          kind="outlined"
          onPress={() =>
            confirm(
              `Leave ${name}?`,
              g.family.members.length <= 1
                ? "You're the last one in it, so the group and its shared recipe box are deleted. Copies you pulled into My box stay."
                : "You'll stop seeing its shared box. Your own recipes stay in My box, and you can be invited back.",
              'Leave',
              () => {
                // As the family's Leave (and the website's): one chance to copy the group's recipes into your own box.
                const leave = (): void => void run(() => friendGroups.leave(g.id), undefined, onBack);
                if (boxCount === 0) return leave();
                Alert.alert(
                  'Copy the group recipes first?',
                  `The group box has ${boxCount} ${boxCount === 1 ? 'recipe' : 'recipes'}. Copy them into your own box before you leave? Ones you already have are skipped; photos don't come along. This is your only chance.`,
                  [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Just leave', style: 'destructive', onPress: leave },
                    {
                      text: 'Copy, then leave',
                      onPress: () =>
                        void run(async () => {
                          // Each copy as it stands, with its Tidy up flags and your own marks on it, as the family's.
                          const n = await g.box.copyAll((k) => setMessage(`Copying… ${k} so far`), (id) => sharedMarks?.marks.value.get(SharedMarkKeys.family(g.id, id)) ?? null);
                          await friendGroups.leave(g.id);
                          // This screen closes once you've left, so the count comes as an alert.
                          Alert.alert(`You left ${name}`, `Copied ${n} ${n === 1 ? 'recipe' : 'recipes'} into your box.`);
                        }, undefined, onBack),
                    },
                  ],
                );
              },
            )
          }
        />
      </ScrollView>
    </View>
  );
}

export function GroupsTab({ groups, auth, onOpen, onOpenBox, onSetStartupBox, onAccount, footer, badge, agreements, family = null, onOpenFamily, friendGroups = null, onOpenFriendGroup }: {
  groups: GroupsRepository; auth: AuthService; onOpen: (id: string) => void; onAccount: () => void; footer?: ReactNode;
  /** Friend Groups (2026-12-01): groups that share only a recipe box. */
  friendGroups?: FriendGroupsService | null;
  onOpenFriendGroup?: (id: string) => void;
  /** The family card on top, as on the website's Groups page (Todd 2026-12-01: the two showed different things). */
  family?: FamilyService | null;
  onOpenFamily?: () => void;
  /** Recipes, showing this group's box (after joining it). */
  onOpenBox?: (groupId: string) => void;
  /** Settings > Recipe box on startup ('' = My box, 'family', or a group id); offered after a join. */
  onSetStartupBox?: (box: string) => void;
  /** The Terms of Use are agreed once before the first create or join (1.0.13, UGC). */
  agreements?: AccountAgreements;
  /** Under a group's name, e.g. "Cooking now". */
  badge?: (g: Group) => ReactNode;
}) {
  const t = useTheme();
  const user = useStateFlow(auth.signedInUser);
  const list = useStateFlow(groups.groups);
  const fam = useStateFlow(family?.family ?? NO_FAMILY);
  const pendingJoin = useStateFlow(groups.pendingJoinCode);
  const invites = useObserved<GroupInvite[]>((cb) => groups.observeInvites(cb), [], [groups, user?.uid]);
  const familyInvites = useStateFlow(family?.invites ?? NO_FAMILY_INVITES);
  const friends = useStateFlow(friendGroups?.groups ?? NO_FRIENDS);
  const [mode, setMode] = useState<'none' | 'create' | 'join'>(pendingJoin !== null ? 'join' : 'none');
  const [createKind, setCreateKind] = useState<'class' | 'friends'>('class');
  const [name, setName] = useState('');
  const [code, setCode] = useState(pendingJoin ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (pendingJoin !== null && user !== null) {
      setCode(formatCodeInput(groups.consumeJoinCode() ?? ''));
      setMode('join');
    }
  }, [pendingJoin, user, groups]);

  // Todd (2026-12-01): joining should greet you and take you to the group's recipe box, and ask whether Coquina should
  // open on that box from now on (the same setting as Settings > Recipe box on startup).
  const welcome = (g: Group): void => {
    const go = (): void => (onOpenBox !== undefined ? onOpenBox(g.id) : onOpen(g.id));
    const startup = (): void => (onSetStartupBox?.(g.id), go());
    Alert.alert(
      `Welcome to ${g.name}!`,
      `You're in. Its recipes are in Recipes under ${g.name}, and you can vote on them there. The teacher adds them; copy any you like to My box.` +
        (onSetStartupBox !== undefined ? `\n\nOpen Coquina on ${g.name}'s recipes every time it starts? You can change this in Settings > Recipe box on startup.` : ''),
      onSetStartupBox !== undefined
        ? [{ text: 'Not now', style: 'cancel', onPress: go }, { text: 'Yes, on startup', onPress: startup }]
        : [{ text: 'See its recipes', onPress: go }],
      { cancelable: true, onDismiss: go },
    );
  };
  const welcomeFamily = (name: string): void => {
    const go = (): void => onOpenFamily?.();
    if (onSetStartupBox === undefined) return go();
    Alert.alert(
      `Welcome to ${name}!`,
      `You now share its meal plan and grocery list, and its recipes are in Recipes under Family.\n\nOpen Coquina on the Family box every time it starts? You can change this in Settings > Recipe box on startup.`,
      [{ text: 'Not now', style: 'cancel', onPress: go }, { text: 'Yes, on startup', onPress: () => (onSetStartupBox('family'), go()) }],
      { cancelable: true, onDismiss: go },
    );
  };

  const welcomeFriends = (id: string, name: string): void => {
    const go = (): void => onOpenBox?.(friendBoxId(id));
    Alert.alert(
      `Welcome to ${name}!`,
      `You now share its recipe box: it's in Recipes under ${name}. Your meal plan and grocery list stay your own. To add yours, open My box, tap Select, and pick Add to ${name}.`,
      [{ text: 'See its recipes', onPress: go }],
      { cancelable: true, onDismiss: go },
    );
  };

  const act = async (run: () => Promise<GroupResult>, then?: (r: GroupResult) => void): Promise<void> => {
    if (busy) return;
    if (agreements !== undefined && !(await ensureTermsAccepted(agreements, user?.uid ?? null))) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await run();
      setMessage(resultText(r));
      then?.(r);
    } catch {
      setMessage("That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar title="Groups" />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {user === null ? (
          <>
            <Text style={{ color: t.onSurface }}>Share a recipe box with family or friends and vote on favorites.</Text>
            <Note text="Groups need you to sign in, so everyone sees the same box. Everything else works without it." />
            {pendingJoin !== null && <Note text={`Sign in to join ${InviteCodes.display(pendingJoin)}.`} warn />}
            <Button label="Account" onPress={onAccount} />
          </>
        ) : (
          <>
            {invites.map((i) => (
              <View key={i.id} style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }}>
                  {i.fromName} invited you to {i.groupName}
                </Text>
                <View style={styles.row}>
                  {/* 2026-12-01: an accepted invite gets the same welcome (and "open on startup?") as a typed code. */}
                  <Button label="Join" onPress={() => void act(() => groups.acceptInvite(i), (r) => r.kind === 'Ok' && r.group !== null && welcome(r.group))} />
                  <Button label="No thanks" kind="outlined" onPress={() => void groups.dismissInvite(i)} />
                </View>
              </View>
            ))}
            {family !== null &&
              familyInvites.map((i) => (
                <View key={i.id} style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
                  <Text style={{ color: t.onSurface, fontWeight: '600' }}>
                    {i.fromName} invited you to their {i.friends ? 'friend group' : 'family'}, {i.familyName}
                  </Text>
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                    {i.friends
                      ? 'A friend group shares one recipe box. Your meal plan, grocery list and family stay as they are.'
                      : 'A family shares one meal plan and one grocery list. You keep your own recipes.'}
                  </Text>
                  <View style={styles.row}>
                    <Button
                      label="Join"
                      onPress={() => {
                        let joined: string | JoinedFriendGroup | null = null;
                        void act(
                          async () => {
                            try {
                              joined = await family.acceptInvite(i);
                              return GroupResults.ok({ message: null });
                            } catch (e) {
                              return GroupResults.failed(e instanceof FamilyException ? e.message : "That didn't work. Try again.");
                            }
                          },
                          (r) => {
                            if (r.kind !== 'Ok' || joined === null) return;
                            if (typeof joined === 'string') welcomeFamily(joined);
                            else welcomeFriends(joined.familyId, joined.name);
                          },
                        );
                      }}
                    />
                    <Button label="No thanks" kind="outlined" onPress={() => void family.dismissInvite(i)} />
                  </View>
                </View>
              ))}
            {family !== null && (
              <Pressable onPress={onOpenFamily} accessibilityRole="button" style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 12, fontWeight: '700' }}>FAMILY</Text>
                {fam !== null ? (
                  <>
                    <Text style={{ color: t.onSurface, fontWeight: '600', fontSize: 16 }}>{fam.name || 'Family'}</Text>
                    <Text style={{ color: t.onSurfaceVariant }}>
                      {fam.members.length} {fam.members.length === 1 ? 'member' : 'members'} ·{' '}
                      {familySyncs(fam) ? 'sharing one meal plan and grocery list' : fam.syncUntil !== null ? 'family sync paused' : 'sharing starts once someone has a feature pack'}
                    </Text>
                  </>
                ) : (
                  <>
                    <Text style={{ color: t.onSurface, fontWeight: '600', fontSize: 16 }}>No family yet</Text>
                    <Text style={{ color: t.onSurfaceVariant }}>Share one meal plan and grocery list. Tap here to start a family, or use Join with a code below for an invite.</Text>
                  </>
                )}
              </Pressable>
            )}
            {(list.length > 0 || friends.length > 0) && <Text style={[styles.h2, { color: t.onSurface }]}>Your groups</Text>}
            {friends.map((g) => (
              <Pressable key={g.id} onPress={() => onOpenFriendGroup?.(g.id)} accessibilityRole="button" style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 12, fontWeight: '700' }}>FRIEND GROUP</Text>
                <Text style={{ color: t.onSurface, fontWeight: '600', fontSize: 16 }}>{g.family.name}</Text>
                <Text style={{ color: t.onSurfaceVariant }}>
                  {g.family.members.length} {g.family.members.length === 1 ? 'member' : 'members'} · sharing one recipe box
                </Text>
              </Pressable>
            ))}
            {list.map((g) => (
              <Pressable key={g.id} onPress={() => onOpen(g.id)} accessibilityRole="button" style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
                <Text style={{ color: t.onSurface, fontWeight: '600', fontSize: 16 }}>{g.name}</Text>
                <Text style={{ color: t.onSurfaceVariant }}>
                  {g.members.length} {g.members.length === 1 ? 'member' : 'members'}
                  {Groups.isOwner(g, user.uid) ? ' · you own it' : ''}
                </Text>
                {badge?.(g)}
              </Pressable>
            ))}
            {list.length === 0 && <Text style={{ color: t.onSurface }}>Share a recipe box with family or friends and vote on favorites.</Text>}
            <View style={styles.row}>
              <Chip label="Create a group" selected={mode === 'create'} onPress={() => setMode(mode === 'create' ? 'none' : 'create')} />
              <Chip label="Join with a code" selected={mode === 'join'} onPress={() => setMode(mode === 'join' ? 'none' : 'join')} />
            </View>
            {mode === 'create' && (
              <View style={{ gap: space.sm }}>
                {friendGroups !== null && (
                  <View style={styles.row}>
                    <Chip label="Cooking Class" selected={createKind === 'class'} onPress={() => setCreateKind('class')} />
                    <Chip label="Friend Group" selected={createKind === 'friends'} onPress={() => setCreateKind('friends')} />
                  </View>
                )}
                <Field label="Group name" value={name} onChange={setName} placeholder={createKind === 'friends' ? 'Like "Life Together"' : 'Like "Supper Club"'} />
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                  {createKind === 'friends'
                    ? 'One shared recipe box with friends. Everyone keeps their own meal plan, grocery list and advanced features.'
                    : 'Like "Supper Club". Share recipes, vote, and cook together.'}
                </Text>
                <Button
                  label={createKind === 'friends' ? 'Create a friend group' : 'Create a group'}
                  onPress={() => {
                    if (createKind === 'friends' && friendGroups !== null) {
                      let made: string | null = null;
                      return void act(
                        async () => {
                          if (ContentFilter.flags(name)) return GroupResults.failed(ContentFilter.message);
                          try {
                            made = await friendGroups.create(name.trim());
                            return GroupResults.ok({ message: null });
                          } catch (e) {
                            return GroupResults.failed(e instanceof FamilyException ? e.message : "That didn't work. Try again.");
                          }
                        },
                        (r) => {
                          if (r.kind === 'Ok' && made !== null) {
                            setName('');
                            setMode('none');
                            onOpenFriendGroup?.(made);
                          }
                        },
                      );
                    }
                    void act(
                      () => (ContentFilter.flags(name) ? Promise.resolve(GroupResults.failed(ContentFilter.message)) : groups.create(name)),
                      (r) => {
                        if (r.kind === 'Ok' && r.group !== null) {
                          setName('');
                          setMode('none');
                          onOpen(r.group.id);
                        }
                      },
                    );
                  }}
                />
              </View>
            )}
            {mode === 'join' && (
              <View style={{ gap: space.sm }}>
                <Field label="Invite code" value={code} onChange={(v) => setCode(formatCodeInput(v))} placeholder="ABCD-2345" />
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Type the code from a group or family invite with its hyphen, like ABCD-2345. The hyphen goes in by itself as you type.</Text>
                <Button
                  label="Join"
                  onPress={() => {
                    // One box for both kinds of code (Todd 2026-12-01): a code no group has is tried as a family code.
                    let joinedFamily: string | null = null;
                    let joinedFriends: { id: string; name: string } | null = null;
                    void act(
                      async () => {
                        const j = await joinAnyCode(code, (c) => groups.join(c), family === null ? null : (c) => family.join(c));
                        if (j.kind === 'Family') joinedFamily = j.name;
                        if (j.kind === 'Friends') joinedFriends = { id: j.familyId, name: j.name };
                        return j.kind === 'Group' ? GroupResults.ok({ group: j.group, message: j.message }) : j.kind === 'Family' || j.kind === 'Friends' ? GroupResults.ok({ message: j.message }) : j;
                      },
                      (r) => {
                        if (r.kind === 'Ok') {
                          setCode('');
                          setMode('none');
                          const fr = joinedFriends as { id: string; name: string } | null;
                          if (fr !== null) welcomeFriends(fr.id, fr.name);
                          else if (joinedFamily !== null) welcomeFamily(joinedFamily);
                          else if (r.group !== null) welcome(r.group);
                        }
                      },
                    );
                  }}
                />
              </View>
            )}
            {message !== null && <Note text={message} />}
          </>
        )}
        {footer}
      </ScrollView>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ one group

export function GroupDetailScreen({
  groups,
  data,
  auth,
  groupId,
  onBack,
  onOpenRecipe,
  top,
  family = null,
}: {
  groups: GroupsRepository;
  data: DataContainer;
  auth: AuthService;
  /** Its members can be invited in the app too (2026-12-01). */
  family?: FamilyService | null;
  groupId: string;
  onBack: () => void;
  onOpenRecipe: (recipeId: string) => void;
  /** Above the shared box (Cook Together). */
  top?: (g: Group) => ReactNode;
}) {
  const t = useTheme();
  const user = useStateFlow(auth.signedInUser);
  const list = useStateFlow(groups.groups);
  const g = list.find((it) => it.id === groupId) ?? null;
  const recipes = useGroupRecipes(groups, groupId);
  // Todd (2026-12-01): "show the number of recipes they added to the group": the recipes each member shared into it.
  const memberCounts = useMemo(() => countByAdder(recipes.map((r) => r.ownerUid)), [recipes]);
  const [message, setMessage] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const fam = useStateFlow(family?.family ?? NO_FAMILY);
  const [email, setEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteNote, setInviteNote] = useState<string | null>(null);
  const [cookbook, setCookbook] = useState(false);

  if (g === null || user === null) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background }]}>
        <BackBar title="Group" onBack={onBack} />
        <Empty title="This group isn't on this phone any more." body="" />
      </View>
    );
  }
  // Only the class's teacher adds recipes (Todd, 2026-12-02); a Make owner hands that on.
  const teacher = Groups.canAdd(g, user.uid);
  if (sharing && teacher) return <ShareRecipesScreen groups={groups} data={data} group={g} shared={recipes} onBack={() => setSharing(false)} onDone={(m) => (setSharing(false), setMessage(m))} />;

  const owner = Groups.isOwner(g, user.uid);
  const valid = Groups.inviteValid(g, Date.now());
  const run = async (p: Promise<GroupResult>, after?: (r: GroupResult) => void): Promise<void> => {
    const r = await p;
    setMessage(resultText(r));
    after?.(r);
  };
  const confirm = (title: string, body: string, button: string, go: () => void): void =>
    Alert.alert(title, body, [
      { text: 'Cancel', style: 'cancel' },
      { text: button, style: 'destructive', onPress: go },
    ]);

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={g.name} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {g !== null && top?.(g)}
        {message !== null && <Note text={message} />}
        {teacher ? <Button label="Share recipes" onPress={() => setSharing(true)} /> : <Text style={{ color: t.onSurfaceVariant }}>{Groups.TEACHER_ONLY}</Text>}
        {/* Groups make cookbooks too (Todd, 2026-12-01): anyone in the group, from every shared recipe or one tag. */}
        {recipes.length > 0 && <Button label={GROUP_COOKBOOK_LABEL} kind="outlined" onPress={() => setCookbook(true)} />}
        {cookbook && <CookbookDialog group={groupRecipesCookbook(recipes.map((r) => r.recipe), g.name)} onClose={() => setCookbook(false)} />}
        {recipes.length === 0 ? (
          <Text style={{ color: t.onSurfaceVariant }}>{teacher ? 'No recipes shared yet. Tap Share recipes to add some of yours.' : 'No recipes yet.'}</Text>
        ) : (
          recipes.map((r) => (
            <Pressable key={r.recipe.id} onPress={() => onOpenRecipe(r.recipe.id)} accessibilityRole="button" style={styles.recipeRow}>
              <RecipeTile recipe={r.recipe} size={56} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }}>{r.recipe.title}</Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{Ratings.summary(r, user.uid)}</Text>
              </View>
            </Pressable>
          ))
        )}

        <Text style={[styles.h2, { color: t.onSurface }]}>Invite people</Text>
        {valid && g.inviteCode !== null ? (
          <>
            <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700', letterSpacing: 2 }}>{InviteCodes.display(g.inviteCode)}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
              Send the link, or have them open Coquina {'>'} Groups {'>'} Join with a code. Codes work for {InviteCodes.EXPIRY_DAYS} days.
            </Text>
            <Button label="Share invite" kind="outlined" onPress={() => void Share.share({ message: InviteCodes.shareText(g.name, g.inviteCode!) })} />
          </>
        ) : (
          <Text style={{ color: t.onSurfaceVariant }}>No working code. {owner ? 'Make a new one to invite people.' : 'Ask the owner for a new code.'}</Text>
        )}
        {owner && <Button label="New code" kind="outlined" onPress={() => void run(groups.regenerateInvite(g.id))} />}

        {/* 2026-12-01 (tester feedback "Friend invite should come through the app"): invite inside Coquina. People you
            already share a group or family with are listed; anyone else by email, and the server never says whether
            that email has an account. They get Join / No thanks on their Groups tab; the code above stays the fallback. */}
        {valid && g.inviteCode !== null && (
          <View style={{ gap: space.sm }}>
            <Text style={{ color: t.onSurface, fontWeight: '600' }}>Invite someone in Coquina</Text>
            {groups.invitable(g.id, fam === null ? [] : fam.members.map((m) => [m.uid, m.name] as const)).map(([uid, name]) => (
              <View key={uid} style={styles.memberRow}>
                <Text style={{ color: t.onSurface, flex: 1 }}>{name}</Text>
                <Pressable onPress={() => void groups.inviteFriend(g.id, uid, name).then((r) => setInviteNote(resultText(r)))} accessibilityRole="button" accessibilityLabel={`Invite ${name}`} hitSlop={8}>
                  <Text style={{ color: t.primary, fontWeight: '600' }}>Invite</Text>
                </Pressable>
              </View>
            ))}
            <Field label="Their email" value={email} onChange={setEmail} placeholder="name@example.com" />
            <Button
              label="Invite by email"
              kind="outlined"
              onPress={() => {
                if (inviting) return;
                if (!EmailInviteText.looksLikeEmail(email)) return setInviteNote(EmailInviteText.BAD_EMAIL);
                setInviting(true);
                void groups
                  .inviteByEmail(g.id, email)
                  .then((r) => (setInviteNote(resultText(r)), r.kind === 'Ok' && setEmail('')))
                  .finally(() => setInviting(false));
              }}
            />
            {inviteNote !== null && <Note text={inviteNote} />}
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>They see the invite on their Groups tab, with Join or No thanks.</Text>
          </View>
        )}

        <Text style={[styles.h2, { color: t.onSurface }]}>Members</Text>
        {/* Todd (2026-12-02): the recipes each member shared into the group, in one column every member lines up in. */}
        <MemberTable
          counts={memberCounts}
          actionsWidth={(f) => MAKE_OWNER_MENU_WIDTH + space.md + MEMBER_REMOVE_WIDTH * f}
          members={Groups.sortedMembers(g).map((m) => ({
            uid: m.uid,
            name: m.uid === user.uid ? `${m.name} (you)` : m.name,
            badge: m.role === 'OWNER' ? ' (owner)' : null,
            actions: owner && m.uid !== user.uid && (
              <>
              {/* Todd (2026-12-02): the owner hands the group to someone else, and can then leave it. */}
              <MakeOwnerMenu
                kind="class"
                name={m.name}
                onConfirm={() =>
                  void makeOwner('class', g.id, m.uid).then(
                    () => setMessage(OwnerTransfer.done(m.name)),
                    (e: unknown) => setMessage(e instanceof Error ? e.message : "That didn't work. Try again."),
                  )
                }
              />
              <Pressable
                onPress={() => confirm(`Remove ${m.name}?`, "They'll stop seeing the group's box. They can rejoin only with a new invite code.", 'Remove', () => void run(groups.removeMember(g.id, m.uid)))}
                accessibilityRole="button"
                hitSlop={8}
              >
                <Text style={{ color: t.error }} numberOfLines={1} maxFontSizeMultiplier={MEMBER_COLUMN_FONT_CAP}>Remove</Text>
              </Pressable>
              </>
            ),
          }))}
        />

        {owner &&
          (renaming === null ? (
            <Button label="Rename group" kind="outlined" onPress={() => setRenaming(g.name)} />
          ) : (
            <View style={{ gap: space.sm }}>
              <Field label="Group name" value={renaming} onChange={setRenaming} />
              <Button label="Save" onPress={() => void run(groups.rename(g.id, renaming), (r) => r.kind === 'Ok' && setRenaming(null))} />
            </View>
          ))}
        {owner ? (
          g.members.length > 1 ? (
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>You own this group. Remove the other members before deleting it, or make someone else the owner (⋮ beside their name) and then leave.</Text>
          ) : (
            <Button label="Delete group" kind="outlined" onPress={() => confirm(`Delete ${g.name}?`, 'The group and its shared box go away. Your own recipes stay in My box.', 'Delete', () => void run(groups.leave(g.id), (r) => r.kind === 'Ok' && onBack()))} />
          )
        ) : (
          <Button label="Leave group" kind="outlined" onPress={() => confirm(`Leave ${g.name}?`, "You'll stop seeing its shared box. Your own recipes stay in My box.", 'Leave', () => void run(groups.leave(g.id), (r) => r.kind === 'Ok' && onBack()))} />
        )}
      </ScrollView>
    </View>
  );
}

function ShareRecipesScreen({ groups, data, group, shared, onBack, onDone }: { groups: GroupsRepository; data: DataContainer; group: Group; shared: readonly GroupRecipe[]; onBack: () => void; onDone: (message: string) => void }) {
  const t = useTheme();
  const mine = useMemo(() => {
    const there = new Set(shared.map((r) => r.recipe.id));
    return data.recipes.all().filter((r) => !there.has(r.id));
  }, [data, shared]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const share = async (): Promise<void> => {
    // As it stands, with its Tidy up flags (2026-12-02).
    for (const r of mine.filter((it) => picked.has(it.id))) await groups.shareRecipe(group.id, r, data.tidyMarks.get(r.id));
    onDone(`Shared ${picked.size} recipe${picked.size === 1 ? '' : 's'} with "${group.name}".`);
  };
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={`Share with ${group.name}`} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        {mine.length === 0 ? (
          <Text style={{ color: t.onSurface }}>Every recipe of yours is already in this group.</Text>
        ) : (
          <>
            <Text style={{ color: t.onSurfaceVariant }}>The group gets a copy. Your favorite, notes and rating stay yours.</Text>
            <Pressable onPress={() => setPicked(picked.size === mine.length ? new Set() : new Set(mine.map((r) => r.id)))} accessibilityRole="button" hitSlop={8}>
              <Text style={{ color: t.primary }}>{picked.size === mine.length ? 'Select none' : 'Select all'}</Text>
            </Pressable>
            {mine.map((r) => {
              const on = picked.has(r.id);
              return (
                <Pressable
                  key={r.id}
                  onPress={() => {
                    const next = new Set(picked);
                    if (on) next.delete(r.id);
                    else next.add(r.id);
                    setPicked(next);
                  }}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  style={styles.recipeRow}
                >
                  <Checkbox checked={on} />
                  <RecipeTile recipe={r} size={44} />
                  <Text style={{ color: t.onSurface, flex: 1 }}>{r.title}</Text>
                </Pressable>
              );
            })}
          </>
        )}
      </ScrollView>
      {picked.size > 0 && (
        <View style={{ padding: space.lg }}>
          <Button label={`Share ${picked.size}`} onPress={() => void share()} />
        </View>
      )}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ one shared recipe

/** A group's recipe (Todd, 2026-12-01: "how do we make group and family look identical to the personal recipes"):
 * shown on the same recipe page as your own (RecipeScreen with this host). Your stars are your group vote; your face,
 * heart and notes are your own (SharedMarks). Only the person who shared it changes it (Edit opens their own recipe and
 * shares it again); they and the group's owner may take it out. Save a copy, Take out, Report and Block are in the +. */
export function GroupRecipeScreen({
  groups,
  data,
  auth,
  groupId,
  recipeId,
  onBack,
  onOpenOwn,
  safety,
  sharedMarks,
  family = null,
  familyBox = null,
  onEditOwn,
  page,
}: {
  groups: GroupsRepository;
  /** Copy to… lists the family box (in a family). */
  familyBox?: FamilyBox | null;
  data: DataContainer;
  auth: AuthService;
  groupId: string;
  recipeId: string;
  onBack: () => void;
  onOpenOwn: (id: string) => void;
  /** Report someone else's shared recipe, or block them (1.0.13, UGC). */
  safety?: Safety;
  sharedMarks: SharedMarks;
  /** Add to a day for someone else's recipe: shared with the family so it opens from the plan (in a family only). */
  family?: FamilyService | null;
  /** Edit: the sharer's own recipe in My box, shared again on save. */
  onEditOwn: (ownId: string) => void;
  page: (host: SharedRecipeHost) => ReactNode;
}) {
  const t = useTheme();
  const user = useStateFlow(auth.signedInUser);
  const recipes = useGroupRecipes(groups, groupId);
  const allMarks = useStateFlow(sharedMarks.marks);
  const [reporting, setReporting] = useState(false);
  const copyOptions = useCopyOptions({ group: groupId }, familyBox, groups);
  // Todd (2026-12-01): everyone else's at the bottom: their group votes, and the faces and hearts they share.
  const [shared, setShared] = useState<readonly OthersMarks[] | null>(null);
  useEffect(() => {
    let live = true;
    setShared(null);
    void othersBoxMarks('group', groupId, recipeId).then((o) => live && setShared(o));
    return () => {
      live = false;
    };
  }, [groupId, recipeId]);
  const gr = recipes.find((it) => it.recipe.id === recipeId) ?? null;
  const g = groups.group(groupId);

  if (gr === null) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background }]}>
        <BackBar title="Group recipe" onBack={onBack} />
        <Empty title="This recipe isn't in the group's box any more." body="Whoever shared it may have taken it out." />
      </View>
    );
  }
  const r: Recipe = gr.recipe;
  const mine = user !== null && gr.ownerUid === user.uid;
  const myVote = GroupRecipes.myVote(gr, user?.uid);
  const avg = GroupRecipes.average(gr);
  const canTakeOut = user !== null && (mine || (g !== null && Groups.isOwner(g, user.uid)));
  // The sharer edits their own recipe (the group's copy is it, shared); gone from their box, there is nothing to edit.
  const canChange = mine && data.recipes.get(recipeId) !== null;
  const groupName = g?.name ?? 'the group';
  const markKey = SharedMarkKeys.group(groupId, recipeId);
  const own = allMarks.get(markKey) ?? NO_MARKS;
  const say = (x: GroupResult): void => {
    if (x.kind !== 'Ok') Alert.alert(groupName, resultText(x) ?? "That didn't work. Try again.");
  };
  // Todd (2026-12-01): "Save a copy to My box" became Copy to… (My box, the family box, your other groups). A My box
  // copy keeps your own marks on it; your own shared recipe goes on from the one in My box.
  const ownCopy = mine ? data.recipes.get(recipeId) : null;
  const copyTo = {
    options: copyOptions,
    run: (key: string) =>
      copyRecipeTo(key, {
        data,
        familyBox,
        groups,
        recipe: ownCopy ?? r,
        own: ownCopy !== null,
        // Todd (2026-12-02): "pull flags and everything as-is": the group's copy as it stands, with its Tidy up flags.
        tidy: gr.tidy ?? null,
        toMine: () => {
          const saved = data.recipes.save(GroupRecipes.myCopy(gr, newId(), own, myVote));
          data.tidyMarks.adopt(saved.id, gr.tidy ?? null, data.clock());
          return Promise.resolve(saved);
        },
        onOpenOwn,
      }),
  };
  const remove = (): void =>
    Alert.alert('Take it out of the group?', mine ? 'It leaves the group for everyone. Your own recipe stays in My box.' : 'It leaves the group for everyone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Take out',
        style: 'destructive',
        onPress: () =>
          void groups.unshareRecipe(groupId, recipeId).then((x) => {
            if (x.kind === 'Ok') onBack();
            else say(x);
          }),
      },
    ]);
  const menu: MenuItem[] = [];
  if (canTakeOut) menu.push({ icon: 'delete_outline_rounded', label: 'Take out of the group', run: remove });
  if (!mine && user !== null && safety !== undefined) {
    menu.push({ icon: 'flag_outlined', label: 'Report this recipe', run: () => setReporting(true) });
    menu.push({ icon: 'close_rounded', label: `Block ${gr.ownerName ?? 'them'}`, run: () => confirmBlock(safety, gr.ownerUid, gr.ownerName ?? '', (done) => done && onBack()) });
  }
  const inFamily = family !== null && family.family.value !== null;
  // Votes are the group's own (gr.votes); faces and hearts come from boxMarks. One row per other member.
  const names = new Map((g?.members ?? []).map((m) => [m.uid, m.name]));
  const byUid = new Map<string, OthersMarks>((shared ?? []).map((p) => [p.uid, p]));
  for (const [uid, v] of Object.entries(gr.votes)) {
    if (uid === user?.uid || !names.has(uid)) continue;
    const p = byUid.get(uid);
    byUid.set(uid, { uid, name: p?.name ?? names.get(uid) ?? 'Member', rating: typeof v === 'number' && v >= 1 && v <= 5 ? v : null, easeRating: p?.easeRating ?? null, favorite: p?.favorite ?? false });
  }
  const vote = (uid: string): number | null => {
    const v = gr.votes[uid];
    return typeof v === 'number' && v >= 1 && v <= 5 ? v : null;
  };
  const others =
    shared === null
      ? null
      : [...byUid.values()]
          .filter((p) => p.uid !== user?.uid)
          .map((p) => ({ ...p, rating: vote(p.uid) }))
          .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || a.name.localeCompare(b.name));
  const host: SharedRecipeHost = {
    recipe: r,
    byline: mine ? `You shared this in ${groupName}.` : `Shared by ${gr.ownerName ?? 'a member'} in ${groupName}.`,
    ratingNote: avg === null ? 'Your stars are your vote in the group. No votes yet.' : `Your stars are your vote in the group. Group average ${Ratings.format(avg)}.`,
    marks: { ...own, rating: myVote },
    setMarks: (patch) => {
      const { rating, ...rest } = patch;
      if ('rating' in patch) void (rating === null || rating === undefined ? groups.clearVote(groupId, recipeId) : groups.vote(groupId, recipeId, rating)).then(say);
      if (Object.keys(rest).length > 0) void sharedMarks.set(markKey, rest).catch(() => {});
      if ('easeRating' in patch || 'favorite' in patch || 'rating' in patch) {
        publishBoxMarks('group', groupId, recipeId, { ...own, ...rest, rating: 'rating' in patch ? (rating ?? null) : myVote });
      }
    },
    others,
    canChange,
    canRemove: canTakeOut,
    removeLabel: 'Take out of the group',
    saveSimplified: (st) => {
      const mineNow = data.recipes.get(recipeId);
      if (mineNow === null) return Promise.resolve('Simplified here.');
      data.recipes.setSimplified(recipeId, st);
      return groups.shareRecipe(groupId, copyRecipe(mineNow, { simplifiedSteps: st }), data.tidyMarks.get(recipeId)).then((x) => (x.kind === 'Ok' ? 'Simplified steps saved to your recipe and the group.' : (resultText(x) ?? 'Simplified here.')));
    },
    // Optional ingredients' switches (2026-12-07): your own recipe changes, and the group gets the new copy.
    saveIngredients: mine
      ? (ingredients) => {
          const now = data.recipes.update(recipeId, (x) => copyRecipe(x, { ingredients }));
          if (now === null) return Promise.resolve('Switched here only.');
          return groups.shareRecipe(groupId, now, data.tidyMarks.get(recipeId)).then((x) => (x.kind === 'Ok' ? null : (resultText(x) ?? 'Switched on your recipe only.')));
        }
      : undefined,
    plan: !mine && inFamily ? (recipe, day, slot) => family.planRecipe(recipe, day, slot, gr.tidy ?? null) : undefined,
    edit: () => onEditOwn(recipeId),
    remove,
    menu,
    copyTo,
    overlay:
      reporting && safety !== undefined ? (
        <ReportModal
          safety={safety}
          base={ContentReports.of('groupRecipe', `groups/${groupId}/recipes/${recipeId}`, { targetOwnerUid: gr.ownerUid, excerpt: r.title })}
          title="Report this recipe"
          onClose={() => setReporting(false)}
        />
      ) : null,
  };
  return <>{page(host)}</>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 3 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  card: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.sm },
  note: { borderRadius: radius.md, padding: space.md },
  h2: { fontSize: 17, fontWeight: '700', marginTop: space.sm },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  recipeRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
  memberRow: { flexDirection: 'row', alignItems: 'center', minHeight: 40 },
});
