// First run (Flutter features/firstrun/welcome_screen.dart), shown only while settings.firstRunDone is false: Welcome ->
// optional sign-in (a clear Skip) -> the recipe box. Todd (2026-12-07, "simplify" #5): a stranger used to pass up to
// seven screens first ("How do you use Coquina?", a three-page herb & spice starter, the samples page). Now the Home
// cook preset is set quietly (Settings > Experience changes it), the starter waits on the empty Pantry (its own
// button), and the 3 sample recipes are simply in the box. A first run left mid-way on an older step finishes the
// same way. onDone runs only after firstRunDone is saved.
import {
  AuthMessages,
  FIRST_RUN_WORDS,
  KotlinRandom,
  pickWelcomeCards,
  RecipePhotos,
  type AuthResult,
  type AuthService,
  type DataContainer,
  FirstRunSteps,
  type FirstRunPlace,
  Experience,
  type Recipe,
  type WelcomeCard,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { display, DISPLAY_FONT, scaled, Text } from '../typography';
import { Button, photoSource } from '../components';
import { AppleSignInButton } from '../AppleSignInButton';
import { useStateFlow } from '../hooks';
import { useBackStep } from '../shellBar';
import { BRAND, radius, space, useTheme } from '../theme';
import { choosePreset } from './ExperienceScreen';

export function WelcomeScreen({ data, auth, onDone }: { data: DataContainer; auth: AuthService; onDone: () => void }) {
  // Where the person was when they last left first run (core firstrun/firstRunSteps.ts): leaving the app mid-way, or
  // Back on Welcome, keeps the picks and opens here again.
  const [step, setStepNow] = useState<FirstRunPlace>(() => FirstRunSteps.parse(data.settings.firstRunStep.value));
  const user = useStateFlow(auth.signedInUser);
  const [arrivedSignedOut, setArrivedSignedOut] = useState(true);
  // Experience (Todd, 2026-12-01): "How do you use Coquina?" right after sign-in, Home cook pre-picked. A person who
  // hides the Pantry skips the herb & spice starter.
  const starterSkipped = (): boolean => {
    const hidden = Experience.parseHidden(data.settings.experienceHidden.value);
    return hidden.has('pantry') || hidden.has('starter');
  };
  const setStep = (next: FirstRunPlace): void => {
    setStepNow(next);
    data.settings.setFirstRunStep(next);
  };
  // The step this screen opened on. One this version no longer shows finishes first run in the first commit, and
  // React runs that (a child's effect) BEFORE the effect below, which then wrote "not done" over it: the next start
  // showed Welcome and the sign-in step all over again. Any new install can meet it: the store build still has the
  // long first run, and the update with the short one arrives at the second start.
  const openedOn = useRef(step);
  useEffect(() => {
    if (FirstRunSteps.finishesAtOnce(openedOn.current)) return;
    // Still in first run, said outright: the old fallback reads a finished starter as "first run done", which would
    // skip the rest of the steps on the next start.
    data.settings.setFirstRunDone(false);
  }, [data]);
  // Android's Back: one step back; on Welcome it is Android's (the app goes to the background, the step kept). The
  // starter's pages answer first (its own back arrow).
  useBackStep(() => {
    const to = FirstRunSteps.back(step, starterSkipped());
    if (to === null) return false;
    setStep(to);
    return true;
  });

  // Move on from the sign-in step on the auth state, not only on the button's answer.
  useEffect(() => {
    if (step === 'SIGN_IN' && arrivedSignedOut && user !== null) {
      setArrivedSignedOut(false);
      setStep('EXPERIENCE');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, user, arrivedSignedOut]);

  if (step === 'WELCOME')
    return (
      <Hero
        data={data}
        onStart={() => {
          setArrivedSignedOut(auth.signedInUser.value === null);
          setStep('SIGN_IN');
        }}
      />
    );
  if (step === 'SIGN_IN') return <SignInStep auth={auth} onNext={() => setStep('SAMPLES')} onBack={() => setStep('WELCOME')} />;
  return (
    <Finish
      data={data}
      onDone={() => {
        data.settings.setFirstRunStep(null);
        onDone();
      }}
    />
  );
}

/** The last moment of first run: Home cook unless an Experience was already chosen, the samples, then the box. The
 * samples are seeded in the background (signed in, they wait for the account's own recipes; the start-up safety net,
 * seedIfNeeded, finishes them if the app closes first). */
function Finish({ data, onDone }: { data: DataContainer; onDone: () => void }) {
  const t = useTheme();
  useEffect(() => {
    if (data.settings.experienceHidden.value === null) choosePreset(data, 'homeCook');
    void data.seedFirstRunSamples().catch(() => [] as Recipe[]);
    data.settings.setFirstRunDone(true);
    onDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  return (
    <View style={[styles.fill, styles.together, { backgroundColor: t.background, alignItems: 'center' }]}>
      <ActivityIndicator color={t.primary} />
    </View>
  );
}

function Hero({ data, onStart }: { data: DataContainer; onStart: () => void }) {
  const t = useTheme();
  // A new seed each launch, so the cards are re-picked (Kotlin Random.nextLong()).
  const cards = useMemo((): WelcomeCard[] => {
    const seed = BigInt(Math.floor(Math.random() * 2 ** 31)) * BigInt(2 ** 32) + BigInt(Math.floor(Math.random() * 2 ** 32));
    return pickWelcomeCards(data.recipes.all(), KotlinRandom.ofLong(BigInt.asIntN(64, seed)), { photoExists: (p) => RecipePhotos.fileOk(p) });
  }, [data]);
  return (
    <View style={[styles.fill, { backgroundColor: BRAND }]}>
      <ScrollView contentContainerStyle={styles.hero}>
        <Text style={styles.brand} accessibilityRole="header">
          COQUINA
        </Text>
        <View style={styles.band}>
          <Text style={styles.promise}>{FIRST_RUN_WORDS.promise}</Text>
        </View>
        <View style={styles.cards} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {cards.map((c, i) => {
            const src = photoSource(c.photo);
            return src === null ? null : <Image key={c.photo} source={src} style={[styles.card, { transform: [{ rotate: `${(i - 1) * 6}deg` }] }]} />;
          })}
        </View>
        <View style={[styles.panel, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 16 }}>{FIRST_RUN_WORDS.intro}</Text>
          <Button label="Get started" onPress={onStart} />
        </View>
      </ScrollView>
    </View>
  );
}

/** One first-run step. [together]: a short step keeps its buttons with its words, the whole centred on the screen,
 * not a few lines at the top and the buttons far below (bug hunt 2026-12-02: "Cook with family and friends" had a large
 * empty middle). */
function StepFrame({ headline, intro, children, bottom, together = false }: { headline: string; intro: string; children?: React.ReactNode; bottom: React.ReactNode; together?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <ScrollView contentContainerStyle={[styles.body, together && styles.together]}>
        <Text style={[styles.headline, { color: t.primary }]} accessibilityRole="header">
          {headline.toUpperCase()}
        </Text>
        <Text style={{ color: t.onSurfaceVariant }}>{intro}</Text>
        {children}
        {together && <View style={[styles.bottom, { paddingHorizontal: 0 }]}>{bottom}</View>}
      </ScrollView>
      {!together && <View style={styles.bottom}>{bottom}</View>}
    </View>
  );
}

function SignInStep({ auth, onNext, onBack }: { auth: AuthService; onNext: () => void; onBack: () => void }) {
  const t = useTheme();
  const user = useStateFlow(auth.signedInUser);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const run = async (attempt: () => Promise<AuthResult>): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await attempt();
      if (r.kind === 'Error' || r.kind === 'NotConfigured') setMessage(r.message);
    } catch {
      setMessage(AuthMessages.GENERIC);
    } finally {
      setBusy(false);
    }
  };
  return (
    <StepFrame
      together
      headline={FIRST_RUN_WORDS.signInHeadline}
      intro={FIRST_RUN_WORDS.signInIntro}
      bottom={
        user === null ? (
          <>
            {busy ? (<ActivityIndicator color={t.primary} />) : (<><AppleSignInButton auth={auth} onPress={() => void run(() => auth.signInWithApple(null))} /><Button label="Continue with Google" onPress={() => void run(() => auth.signInWithGoogle(null))} /></>)}
            <Button label="Skip for now" kind="outlined" onPress={onNext} />
            <Pressable onPress={onBack} accessibilityRole="button" style={styles.link}>
              <Text style={{ color: t.primary }}>Back</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={{ color: t.onSurfaceVariant }}>Signed in as {user.displayName ?? user.email ?? 'you'}</Text>
            <Button label="Next" onPress={onNext} />
          </>
        )
      }
    >
      <Text style={{ color: t.onSurface }}>Share recipes with your groups, plan meals together, and keep your box backed up on every phone you sign in on.</Text>
      {message !== null && <Text style={{ color: t.error }}>{message}</Text>}
    </StepFrame>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hero: { padding: space.lg, paddingTop: space.xl * 2, gap: space.lg, alignItems: 'center' },
  brand: { color: '#FFFFFF', fontFamily: DISPLAY_FONT, fontSize: scaled(72), lineHeight: scaled(72), letterSpacing: 1 },
  band: { backgroundColor: 'rgba(0,0,0,0.20)', paddingHorizontal: space.md, paddingVertical: 2, borderRadius: 999 },
  promise: { color: '#FFFFFF', fontSize: scaled(16), fontWeight: '700', fontStyle: 'italic' },
  cards: { flexDirection: 'row', justifyContent: 'center', gap: space.sm, height: 140, alignItems: 'center' },
  card: { width: 110, height: 130, borderRadius: radius.md, borderWidth: 3, borderColor: '#FFFFFF' },
  panel: { alignSelf: 'stretch', borderRadius: radius.lg, padding: space.lg, gap: space.md },
  body: { padding: space.lg, paddingTop: space.xl * 2, gap: space.md },
  bottom: { padding: space.lg, gap: space.sm },
  together: { flexGrow: 1, justifyContent: 'center', paddingTop: space.xl },
  headline: { ...display.recipeTitle },
  h2: { fontSize: 16, fontWeight: '600', marginTop: space.md },
  link: { alignSelf: 'center', padding: space.sm },
  sample: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
});
