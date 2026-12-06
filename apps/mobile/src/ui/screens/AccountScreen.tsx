// Account and settings (Flutter features/account): Google sign-in, Reviewer sign-in (email + password), sign-out, and
// the per-phone settings that matter on every screen (units, the Advanced features switch).
import { AuthMessages, clockSkewText, CLOUD_SYNC_NEEDS_PACK, CLOUD_SYNC_NEEDS_PACK_DETAIL, SyncStatuses, type AuthResult, type AuthService, type DataContainer, type SyncStatus } from '@coquina/core';
import { AdvancedFeatures, Experience, EXPERIENCE_PRESETS, Mealtime, MutableStateFlow } from '@coquina/core';

/** No cloud: nobody blocked. */
const NO_BLOCKED = new MutableStateFlow<ReadonlyMap<string, string>>(new Map());
import type { Cloud } from '../../services/cloud';
import { versionLine } from '../../services/runningVersion';
import { useRef, useState } from 'react';
import * as Updates from 'expo-updates';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native';
import { Switch } from '../brandSwitch';
import { Text, TextInput } from '../typography';
import { BackBar, Button } from '../components';
import { AppleSignInButton } from '../AppleSignInButton';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { FamilyScreen } from './FamilyScreen';
import { DeleteSection } from './DeleteSection';
import { AboutSection } from './AboutSection';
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

/** The least time "Get the latest update" spins before it says what it found. */
const UPDATE_SPIN_MS = 2500;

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
    // Todd (feedback 2026-12-02): "have it spin 2.5 seconds so it feels legit". What it says shows only once the
    // spinner has turned for UPDATE_SPIN_MS; a real update still downloads and restarts as soon as it can.
    const spun = new Promise<void>((done) => setTimeout(done, UPDATE_SPIN_MS));
    const say = async (text: string): Promise<void> => {
      await spun;
      setLine(text);
    };
    try {
      const check = await Updates.checkForUpdateAsync();
      if (!check.isAvailable) {
        await say('You have the latest update.');
        return;
      }
      setState('downloading');
      const got = await Updates.fetchUpdateAsync();
      if (!got.isNew) {
        await say('You have the latest update.');
        return;
      }
      await Updates.reloadAsync(); // the app restarts into the new version
    } catch {
      await say("Couldn't get the update. Check the connection and try again.");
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
  const mealtimeOpen = useStateFlow(data.settings.mealtimeOpen);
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
  const versionTaps = useRef(0);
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
  // Back from Family, Experience or Your actions comes back where Settings was scrolled to, not the top (bug hunt
  // 2026-12-03): those screens take the list's place, so its offset is kept here and put back when it returns.
  const scrollY = useRef(0);
  const list = useRef<ScrollViewInstance>(null);
  /** Where Delete account sits in the list, for About > Delete my account. */
  const deleteY = useRef(0);
  const restored = useRef(true);
  const openSub = (open: (on: boolean) => void): void => {
    restored.current = false;
    open(true);
  };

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
      <ScrollView
        ref={list}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        contentOffset={{ x: 0, y: scrollY.current }}
        scrollEventThrottle={64}
        onScroll={(e) => {
          if (restored.current) scrollY.current = e.nativeEvent.contentOffset.y;
        }}
        onContentSizeChange={(_w, h) => {
          // Once the rows are there (Android ignores contentOffset), back to where it was.
          if (restored.current || h <= 0) return;
          restored.current = true;
          list.current?.scrollTo({ y: scrollY.current, animated: false });
        }}
      >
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
          </View>
        )}

        {/* Photo backup is an advanced feature (Todd, 2026-12-01): hidden, and not running, while they are off. */}
        {cloud !== null && advanced && <PhotoBackupSection data={data} photos={cloud.photos} />}
        <VoiceSettings data={data} natural={cloud?.naturalVoice ?? null} />
        {cloud !== null && user !== null && <BlockedPeopleSection safety={cloud.safety} blocked={blocked} />}
        <Text style={[styles.h2, { color: t.onSurface }]}>Settings</Text>
        {cloud !== null && (
          <Pressable onPress={() => openSub(setFamilyOpen)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>Family</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>One meal plan and one grocery list for the whole family, while everyone keeps their own recipes.</Text>
            </View>
            <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />
          </Pressable>
        )}
        {/* Experience (Todd, 2026-12-01): "How do you use Coquina?", and every switch it sets. */}
        <Pressable onPress={() => openSub(setExperienceOpen)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontSize: 16 }}>{EXPERIENCE_TITLE}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
              {experiencePreset !== null ? EXPERIENCE_PRESETS.find((p) => p.id === experiencePreset)?.label : 'Custom'}: choose what the app shows, and hide the rest.
            </Text>
          </View>
          <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />
        </Pressable>
        {cloud !== null && user !== null && <DefaultBoxRow data={data} cloud={cloud} />}
        {/* Todd (2026-12-02): around breakfast, lunch and dinner, open on the recipe planned for that meal (ui/mealtime.ts). */}
        {!experienceHidden.has('plan') && (
          <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>{Mealtime.SETTING_LABEL}</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{Mealtime.SETTING_NOTE}</Text>
            </View>
            <Switch value={mealtimeOpen} onValueChange={(on) => data.settings.setMealtimeOpen(on)} accessibilityLabel={Mealtime.SETTING_LABEL} />
          </View>
        )}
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
          <Switch value={units === 'METRIC'} onValueChange={(on) => data.settings.setUnitSystem(on ? 'METRIC' : 'US')} accessibilityLabel="Metric units" />
        </View>
        <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <View style={{ flex: 1 }}>
            {/* Todd (2026-12-01): say whose advanced features this switch turns off: yours only. Bug hunt (2026-12-03): the
                line said "Turns advanced features off" beside a switch that is ON when they are on; it now says what On
                and Off each do. */}
            <Text style={{ color: t.onSurface, fontSize: 16 }}>Advanced features for me</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
              {familyBlock
                ? 'Your family has turned advanced features off for you (Settings > Family). They can only be turned back on there.'
                : user !== null
                  ? "On: AI help is offered to you. Off: none is offered and nothing is sent for it. For you only: it follows your account to every phone and the website, and your family's settings don't change."
                  : 'On: AI help is offered on this phone. Off: none is offered and nothing is sent for it.'}
            </Text>
          </View>
          <Switch value={chosen && !familyBlock} disabled={familyBlock} onValueChange={(on) => data.settings.setAdvancedFeaturesEnabled(on)} accessibilityLabel="Advanced features for me" />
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
          <Pressable onPress={() => openSub(setPacksOpen)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>Your actions</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>How many advanced feature actions you have, and the packs.</Text>
            </View>
            <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />
          </Pressable>
        )}
        <View onLayout={(e) => { deleteY.current = e.nativeEvent.layout.y; }}>
          <DeleteSection data={data} auth={auth} cloud={cloud} signedIn={user !== null} onDeleted={onDeleted} />
        </View>
        {/* Settings > About (launch audit S2): the version line, Privacy policy, Terms of Use, Delete my account and
            Contact support. Reviewer sign-in (email and password, for App Review and Play's reviewers) was shown to
            everyone under Sign in with Google (bug hunt 2026-12-02). Now it is out of sight: tap the version line five
            times, signed out (the review notes in App Store Connect and Play Console give reviewers that step). */}
        <AboutSection
          version={versionLine()}
          signedIn={user !== null}
          onVersionTap={() => {
            versionTaps.current += 1;
            if (versionTaps.current >= 5 && user === null) setReviewer(true);
          }}
          onDeleteInApp={() => list.current?.scrollTo({ y: Math.max(0, deleteY.current - space.md), animated: true })}
        />
        {user === null && reviewer && (
          <View style={{ gap: space.sm }}>
            <Text style={[styles.h2, { color: t.onSurface }]}>Reviewer sign-in</Text>
            {message !== null && <Text style={{ color: t.error }}>{message}</Text>}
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
