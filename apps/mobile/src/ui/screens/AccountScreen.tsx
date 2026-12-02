// Account and settings (Flutter features/account): Google sign-in, Reviewer sign-in (email + password), sign-out, and
// the per-phone settings that matter on every screen (units, the Advanced features switch).
import { AuthMessages, clockSkewText, CLOUD_SYNC_NEEDS_PACK, CLOUD_SYNC_NEEDS_PACK_DETAIL, SyncStatuses, type AuthResult, type AuthService, type DataContainer, type SyncStatus } from '@coquina/core';
import { AdvancedFeatures, Experience, EXPERIENCE_PRESETS, MutableStateFlow, versionLineText } from '@coquina/core';

/** No cloud: nobody blocked. */
const NO_BLOCKED = new MutableStateFlow<ReadonlyMap<string, string>>(new Map());
import type { Cloud } from '../../services/cloud';
import { useState } from 'react';
import * as Updates from 'expo-updates';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { BackBar, Button } from '../components';
import { AppleSignInButton } from '../AppleSignInButton';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { FamilyScreen } from './FamilyScreen';
import { DeleteSection } from './DeleteSection';
import { PacksScreen } from './PacksScreen';
import { YourFeedbackSection } from '../feedback';
import { EXPORT_BODY, EXPORT_LABEL, ExportDialog, lastBackupLine } from './ExportDialog';
import { COOKBOOK_BODY, COOKBOOK_LABEL, CookbookDialog } from './CookbookDialog';
import { PhotoBackupSection } from './PhotoBackupSection';
import { VoiceSettings } from './VoiceSettings';
import { strengthLabel, strengthOf } from './SimplifyMenu';
import { BlockedPeopleSection } from '../safetyUi';
import { Icon } from '../icons';
import { DefaultBoxRow } from './DefaultBoxRow';
import { EXPERIENCE_TITLE, ExperienceScreen, useHidden } from './ExperienceScreen';

/** The update label the release workflow baked into this bundle when it published it ("12.02.26.1a", core
 * misc/updateLabel.ts); undefined in a store build's own code and in updates published before 2026-12-02. Read ONLY
 * here, in app code: never in app.config.ts or anything else the runtime fingerprint hashes, or published updates would
 * stop reaching the installed store builds. Babel inlines it, so it must stay written out as process.env.EXPO_PUBLIC_…. */
const UPDATE_LABEL: string | undefined = process.env.EXPO_PUBLIC_UPDATE_LABEL;

/** What is running: the version, and whether the code is the build's own or an over-the-air update (and which one).
 * It used to say "2.0.0 (1000)" whatever was installed, which hid whether a phone was on a build that takes updates.
 * From 2.0.0 (1011) it also shows the installed build's own number, read with expo-application (a native module, so
 * older builds, and tests, show the version alone). Todd (2026-12-02): the update is named by its label
 * "MM.DD.YY.<hour><letter>" in Central time, the same on every phone ("Coquina 2.0.0 (1012) · update 12.02.26.1a"),
 * instead of the publish time in the phone's own time zone. */
function versionLine(): string {
  let name = 'Coquina 2.0.0';
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const a = require('expo-application') as { nativeApplicationVersion?: string | null; nativeBuildVersion?: string | null };
    if (a.nativeBuildVersion) name = `Coquina ${a.nativeApplicationVersion ?? '2.0.0'} (${a.nativeBuildVersion})`;
  } catch {
    // a build without expo-application: the version alone
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const u = require('expo-updates') as { isEmbeddedLaunch?: boolean; createdAt?: Date | null };
    return versionLineText(name, { embedded: u.isEmbeddedLaunch !== false, label: UPDATE_LABEL, createdAt: u.createdAt });
  } catch {
    // no expo-updates (tests): fall through
  }
  return versionLineText(name, { embedded: true });
}

/** "Get the latest update", under the version line. Todd (2026-12-01): "can i force a rebuild to current?" Asks for the
 * newest over-the-air update, downloads it and restarts into it; none: says so. Hidden where updates are off (a
 * development build). Disabled while a sync is writing, so the restart never cuts one off. */
function LatestUpdate({ syncing }: { syncing: boolean }) {
  const t = useTheme();
  const [state, setState] = useState<'idle' | 'checking' | 'downloading'>('idle');
  const [line, setLine] = useState<string | null>(null);
  if (!Updates.isEnabled) return null;
  const get = async (): Promise<void> => {
    setLine(null);
    setState('checking');
    try {
      const check = await Updates.checkForUpdateAsync();
      if (!check.isAvailable) {
        setLine('You have the latest update.');
        return;
      }
      setState('downloading');
      const got = await Updates.fetchUpdateAsync();
      if (!got.isNew) {
        setLine('You have the latest update.');
        return;
      }
      await Updates.reloadAsync(); // the app restarts into the new version
    } catch {
      setLine("Couldn't get the update. Check the connection and try again.");
    } finally {
      setState('idle');
    }
  };
  const working = state !== 'idle';
  return (
    <View style={{ alignItems: 'center', gap: space.xs, marginTop: space.sm }}>
      <Pressable
        onPress={() => void get()}
        disabled={working || syncing}
        accessibilityRole="button"
        accessibilityState={{ disabled: working || syncing, busy: working }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: t.primary, borderRadius: 999, paddingHorizontal: space.lg, paddingVertical: 8, opacity: syncing ? 0.5 : 1 }}
      >
        {working && <ActivityIndicator size="small" color={t.primary} />}
        <Text style={{ color: t.primary, fontWeight: '700' }}>{state === 'downloading' ? 'Downloading…' : state === 'checking' ? 'Checking…' : 'Get the latest update'}</Text>
      </Pressable>
      {syncing && !working && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Finishing a sync first…</Text>}
      {line !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13, textAlign: 'center' }}>{line}</Text>}
    </View>
  );
}

const SYNC_TEXT = (s: SyncStatus): string =>
  s.kind === 'Idle' ? 'Backed up' : s.kind === 'Pending' ? `${s.count} ${s.count === 1 ? 'change' : 'changes'} waiting to sync` : s.kind === 'Syncing' ? 'Syncing…' : s.kind === 'Offline' ? 'Offline. Changes sync when you are back online.' : s.kind === 'Error' ? s.message : 'Not syncing';

export function AccountScreen({ data, auth, cloud, onBack, onDeleted, familyOnly = false }: {
  data: DataContainer; auth: AuthService; cloud: Cloud | null; onBack: () => void; onDeleted: () => void;
  /** Opened from the Groups tab's family card: show Settings > Family, and its back goes straight back to Groups. */
  familyOnly?: boolean;
}) {
  const t = useTheme();
  const user = useStateFlow(auth.signedInUser);
  const blocked = useStateFlow(cloud?.safety.blocked ?? NO_BLOCKED);
  const problem = useStateFlow(auth.lastSignInProblem);
  const units = useStateFlow(data.settings.unitSystem);
  const syncStatus = useStateFlow(cloud?.sync.status ?? NOT_SYNCING);
  const needsPack = useStateFlow(cloud?.gate.needsPack ?? NO_PACK_NOTE);
  const lastSync = useStateFlow(data.settings.lastSyncAt);
  // SY-1: said when the server shows this phone's clock is more than two minutes off (sync corrects for it).
  const clockLine = clockSkewText(data.syncClock.skewToReport());
  const lastBackupAt = useStateFlow(data.settings.lastBackupAt);
  const advanced = useStateFlow(data.settings.advancedFeaturesEnabled);
  // Todd's change (2026-11-30): the switch shows the person's own choice; the family may still have them off.
  const chosen = useStateFlow(data.settings.advancedFeaturesChosen);
  const familyBlock = useStateFlow(data.settings.familyBlock);
  const simplifyStrength = strengthOf(useStateFlow(data.settings.simplifyStrength));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [reviewer, setReviewer] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  /** Settings > Family; opened at once by a family invite link. */
  const [experienceOpen, setExperienceOpen] = useState(false);
  const experienceHidden = useHidden(data);
  const experienceOff = useStateFlow(data.settings.advancedOff);
  const experienceAdvanced = useStateFlow(data.settings.advancedFeaturesChosen);
  const experiencePreset = Experience.presetOf({ hidden: experienceHidden, advanced: experienceAdvanced, advancedOff: AdvancedFeatures.parse(experienceOff) });
  const [familyOpen, setFamilyOpen] = useState(() => familyOnly || cloud?.family.pendingCode.value != null);
  /** Todd's change (1.0.15): Settings > Export my recipes. */
  const [exportOpen, setExportOpen] = useState(false);
  const [cookbookOpen, setCookbookOpen] = useState(false);
  const [packsOpen, setPacksOpen] = useState(false);

  const run = async (attempt: () => Promise<AuthResult>): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await attempt();
      if (r.kind === 'Error' || r.kind === 'NotConfigured') setMessage(r.message);
      if (r.kind === 'Success') setPassword('');
    } catch {
      setMessage(AuthMessages.GENERIC);
    } finally {
      setBusy(false);
    }
  };

  if (packsOpen && cloud !== null) return <PacksScreen auth={auth} cloud={cloud} onBack={() => setPacksOpen(false)} />;
  if (experienceOpen) return <ExperienceScreen data={data} onBack={() => setExperienceOpen(false)} />;
  if (familyOpen && cloud !== null) return <FamilyScreen family={cloud.family} auth={auth} notify={{ devices: cloud.familyNotify, settings: data.settings }} familyBox={cloud.familyBox} sharedMarks={cloud.sharedMarks} groups={cloud.groups} startAtFamily={familyOnly} onBack={() => (familyOnly ? onBack() : setFamilyOpen(false))} />;

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Account and settings" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={[styles.h2, { color: t.onSurface }]}>Account</Text>
        {user !== null ? (
          <View style={[styles.card, { backgroundColor: t.surfaceContainerLow }]}>
            <Text style={{ color: t.onSurface, fontSize: 17, fontWeight: '600' }}>{user.displayName ?? user.email ?? 'Signed in'}</Text>
            {user.email !== null && user.displayName !== null && <Text style={{ color: t.onSurfaceVariant }}>{user.email}</Text>}
            {needsPack ? (
              <View style={{ gap: 4 }}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }}>{CLOUD_SYNC_NEEDS_PACK}</Text>
                <Text style={{ color: t.onSurfaceVariant }}>{CLOUD_SYNC_NEEDS_PACK_DETAIL}</Text>
              </View>
            ) : (
              <View style={{ gap: 4 }}>
                <Text style={{ color: t.onSurface }}>{SYNC_TEXT(syncStatus)}</Text>
                {lastSync !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Last synced {new Date(lastSync).toLocaleString()}</Text>}
                {clockLine !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{clockLine}</Text>}
                {cloud !== null && syncStatus.kind !== 'SignedOut' && <Button label="Sync now" kind="outlined" onPress={() => void cloud.sync.syncNow()} />}
              </View>
            )}
            <Button label="Sign out" kind="outlined" onPress={() => void (cloud?.familyNotify.forget() ?? Promise.resolve()).then(() => auth.signOut())} />
          </View>
        ) : (
          <View style={[styles.card, { backgroundColor: t.surfaceContainerLow }]}>
            <Text style={{ color: t.onSurfaceVariant }}>
              Sign in to back up your recipes and share them with your groups. Everything else works without an account.
            </Text>
            {busy ? (<ActivityIndicator color={t.primary} />) : (<><AppleSignInButton auth={auth} onPress={() => void run(() => auth.signInWithApple(null))} /><Button label="Sign in with Google" onPress={() => void run(() => auth.signInWithGoogle(null))} /></>)}
            {message !== null && <Text style={{ color: t.error }}>{message}</Text>}
            {problem !== null && message === null && <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>Last try: {problem}</Text>}
            <Pressable onPress={() => setReviewer(!reviewer)} accessibilityRole="button">
              <Text style={{ color: t.primary }}>{reviewer ? 'Hide reviewer sign-in' : 'Reviewer sign-in'}</Text>
            </Pressable>
            {reviewer && (
              <View style={{ gap: space.sm }}>
                <TextInput
                  value={email}
                  onChangeText={setEmail}
                  autoCapitalize="none"
                  autoComplete="email"
                  keyboardType="email-address"
                  placeholder="Email"
                  placeholderTextColor={t.onSurfaceVariant}
                  style={[styles.input, { backgroundColor: t.surface, color: t.onSurface, borderColor: t.outlineVariant }]}
                />
                <TextInput
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  autoComplete="password"
                  placeholder="Password"
                  placeholderTextColor={t.onSurfaceVariant}
                  style={[styles.input, { backgroundColor: t.surface, color: t.onSurface, borderColor: t.outlineVariant }]}
                />
                <Button label="Sign in" kind="outlined" onPress={() => void run(() => auth.signInWithEmailAndPassword(email, password))} />
              </View>
            )}
          </View>
        )}

        {/* Photo backup is an advanced feature (Todd, 2026-12-01): hidden, and not running, while they are off. */}
        {cloud !== null && advanced && <PhotoBackupSection data={data} photos={cloud.photos} />}
        <VoiceSettings data={data} natural={cloud?.naturalVoice ?? null} />
        {cloud !== null && user !== null && <BlockedPeopleSection safety={cloud.safety} blocked={blocked} />}
        <Text style={[styles.h2, { color: t.onSurface }]}>Settings</Text>
        {cloud !== null && (
          <Pressable onPress={() => setFamilyOpen(true)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>Family</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>One meal plan and one grocery list for the whole family, while everyone keeps their own recipes.</Text>
            </View>
            <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />
          </Pressable>
        )}
        {/* Experience (Todd, 2026-12-01): "How do you use Coquina?", and every switch it sets. */}
        <Pressable onPress={() => setExperienceOpen(true)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontSize: 16 }}>{EXPERIENCE_TITLE}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
              {experiencePreset !== null ? EXPERIENCE_PRESETS.find((p) => p.id === experiencePreset)?.label : 'Custom'}: choose what the app shows, and hide the rest.
            </Text>
          </View>
          <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />
        </Pressable>
        {cloud !== null && user !== null && <DefaultBoxRow data={data} cloud={cloud} />}
        <Pressable onPress={() => setExportOpen(true)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontSize: 16 }}>{EXPORT_LABEL}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{EXPORT_BODY}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13, fontWeight: '600' }}>{lastBackupLine(lastBackupAt)}</Text>
          </View>
          <View style={{ backgroundColor: t.primary, borderRadius: radius.lg, paddingHorizontal: space.md, paddingVertical: space.xs }}>
            <Text style={{ color: t.onPrimary, fontWeight: '700' }}>Back up now</Text>
          </View>
        </Pressable>
        {exportOpen && <ExportDialog data={data} onClose={() => setExportOpen(false)} />}
        <Pressable onPress={() => setCookbookOpen(true)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontSize: 16 }}>{COOKBOOK_LABEL}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{COOKBOOK_BODY}</Text>
          </View>
          <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />
        </Pressable>
        {cookbookOpen && <CookbookDialog data={data} onClose={() => setCookbookOpen(false)} />}
        {/* Todd's change (2026-11-30): the Ideas board and its voting moved into the Feedback sheet. */}
        {user !== null && cloud !== null && (
          <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <YourFeedbackSection uid={user.uid} />
            </View>
          </View>
        )}
        <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <Text style={{ color: t.onSurface, fontSize: 16, flex: 1 }}>Metric units</Text>
          <Switch value={units === 'METRIC'} onValueChange={(on) => data.settings.setUnitSystem(on ? 'METRIC' : 'US')} />
        </View>
        <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <View style={{ flex: 1 }}>
            {/* Todd (2026-12-01): say whose advanced features this switch turns off: yours only. */}
            <Text style={{ color: t.onSurface, fontSize: 16 }}>Advanced features for me</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
              {familyBlock
                ? 'Your family has turned advanced features off for you (Settings > Family). They can only be turned back on there.'
                : user !== null
                  ? "Turns advanced features off for you only: no AI help is offered and nothing is sent for it. Follows your account to every phone and the website. Your family's settings don't change."
                  : 'Turns advanced features off on this phone: no AI help is offered and nothing is sent for it.'}
            </Text>
          </View>
          <Switch value={chosen && !familyBlock} disabled={familyBlock} onValueChange={(on) => data.settings.setAdvancedFeaturesEnabled(on)} />
        </View>
        {advanced && simplifyStrength !== null && (
          // Todd (2026-11-30): the way back from the Simplify menu's "Remember my preference".
          <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>Simplify strength</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Always {strengthLabel(simplifyStrength)}. Turn off to pick each time.</Text>
            </View>
            <Switch value onValueChange={(on) => { if (!on) data.settings.setSimplifyStrength(''); }} accessibilityLabel="Remember the Simplify strength" />
          </View>
        )}
        {cloud !== null && advanced && (
          <Pressable onPress={() => setPacksOpen(true)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>Your actions</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>How many advanced feature actions you have, and the packs.</Text>
            </View>
            <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />
          </Pressable>
        )}
        <DeleteSection data={data} auth={auth} cloud={cloud} signedIn={user !== null} onDeleted={onDeleted} />
        <Text style={{ color: t.onSurfaceVariant, marginTop: space.xl, textAlign: 'center' }}>{versionLine()}</Text>
        <LatestUpdate syncing={syncStatus.kind === 'Syncing'} />
      </ScrollView>
    </View>
  );
}

const NOT_SYNCING = new MutableStateFlow<SyncStatus>(SyncStatuses.signedOut).asStateFlow();
const NO_PACK_NOTE = new MutableStateFlow<boolean>(false).asStateFlow();

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  h2: { fontSize: 20, fontWeight: '700', marginTop: space.md },
  card: { borderRadius: radius.lg, padding: space.lg, gap: space.md },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, gap: space.md },
});
