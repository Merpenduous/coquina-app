// Port of coquina_flutter lib/domain/fakes/cloud_fakes.dart and fakes.dart (Kotlin CloudFakes.kt, Fakes.kt): fakes for
// every milestone-2 contract. Defaults behave like a signed-out, offline app with nothing set up. Tests flip the knobs
// (signInAllowed, setUser, setEntitlement, ...). Async bodies run synchronously up to their first await, as the Kotlin
// bodies (which never suspend) do, so counters move at the call.
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { LocalDate } from '../kotlin/time';
import {
  AiResults,
  APPLE_NOT_CONFIGURED_MESSAGE,
  aiQuota,
  AuthResults,
  authUser,
  authUserEquals,
  checkOfferDefault,
  EmailSignInMessages,
  ENTITLEMENT_NONE,
  entitlement,
  entitlementEquals,
  PLUS_PRODUCT_ID,
  playSubscription,
  plusOffer,
  SyncStatuses,
  type AiGateway,
  type AiKind,
  type AiQuota,
  type AiResult,
  type AuthResult,
  type AuthService,
  type AuthUser,
  type BillingGateway,
  type Entitlement,
  type EntitlementService,
  type EntitlementSource,
  type GroceryStoreService,
  type OfferCheck,
  type PlaySubscription,
  type PlusOffer,
  type PurchaseResult,
  type SyncService,
  type SyncStatus,
  type UiHost,
} from './cloudContracts';

export const DEMO_USER: AuthUser = authUser('demo-uid', 'cook@example.com', 'Demo Cook', null);

/** Signed out by default. With signInAllowed = false (the app default) sign-in answers NotConfigured, so the UI shows
 * "Google sign-in is being set up". Tests pass signInAllowed: true to get demoUser back. */
export class FakeAuthService implements AuthService {
  signInAllowed: boolean;
  readonly demoUser: AuthUser;
  private readonly user: MutableStateFlow<AuthUser | null>;
  readonly signedInUser: StateFlow<AuthUser | null>;
  private readonly problem = new MutableStateFlow<string | null>(null);
  readonly lastSignInProblem: StateFlow<string | null> = this.problem.asStateFlow();
  private signInCount = 0;
  private appleSignInCount = 0;

  /** When set (and signInAllowed), the next sign-ins answer this instead of demoUser; an Error also sets
   * lastSignInProblem. */
  scriptedResult: AuthResult | null = null;
  /** What an Error from scriptedResult leaves in lastSignInProblem (the real service keeps just Google's code). */
  scriptedProblem: string | null = null;

  /** Todd's change (1.0.23): the one test credential "Reviewer sign-in" accepts. Null = not set up. */
  reviewerCredential: { email: string; password: string } | null = null;
  /** When set, the next reviewer sign-ins answer this instead (an Error leaves lastSignInProblem alone). */
  scriptedEmailResult: AuthResult | null = null;
  /** Every email sign-in call, in order. */
  readonly emailSignInCalls: [string, string][] = [];

  /** Phase 7: "Continue with Apple" is offered only when a test sets this. */
  appleSignInAllowed = false;
  scriptedAppleResult: AuthResult | null = null;

  constructor(o: { initialUser?: AuthUser | null; signInAllowed?: boolean; demoUser?: AuthUser } = {}) {
    this.signInAllowed = o.signInAllowed ?? false;
    this.demoUser = o.demoUser ?? DEMO_USER;
    this.user = new MutableStateFlow<AuthUser | null>(o.initialUser ?? null, authUserEquals);
    this.signedInUser = this.user.asStateFlow();
  }

  get googleSignInAvailable(): boolean {
    return this.signInAllowed;
  }

  get appleSignInAvailable(): boolean {
    return this.appleSignInAllowed;
  }

  get signInCalls(): number {
    return this.signInCount;
  }

  get appleSignInCalls(): number {
    return this.appleSignInCount;
  }

  async signInWithGoogle(_host: UiHost): Promise<AuthResult> {
    return this.signIn();
  }

  async signInWithGoogleIdToken(_idToken: string): Promise<AuthResult> {
    return this.signIn();
  }

  async signOut(): Promise<void> {
    this.user.value = null;
  }

  setUser(value: AuthUser | null): void {
    this.user.value = value;
  }

  setLastSignInProblem(value: string | null): void {
    this.problem.value = value;
  }

  /** The account a matching reviewer sign-in gives: no display name, as a Firebase email/password account has none. */
  reviewerUserFor(email: string): AuthUser {
    return authUser('reviewer-uid', email, null, null);
  }

  async signInWithEmailAndPassword(email: string, password: string): Promise<AuthResult> {
    this.emailSignInCalls.push([email, password]);
    const r = this.scriptedEmailResult;
    if (r !== null) {
      if (r.kind === 'Success') this.user.value = r.user;
      return r;
    }
    const ok = this.reviewerCredential;
    if (ok === null) return AuthResults.notConfigured(EmailSignInMessages.NOT_SET_UP);
    // Dart String.trim (the email box's whitespace).
    if (email.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '') !== ok.email || password !== ok.password) return AuthResults.error(EmailSignInMessages.NO_MATCH);
    const user = this.reviewerUserFor(ok.email);
    this.user.value = user;
    return AuthResults.success(user);
  }

  async signInWithApple(_host: UiHost): Promise<AuthResult> {
    this.appleSignInCount++;
    if (!this.appleSignInAllowed) return AuthResults.notConfigured(APPLE_NOT_CONFIGURED_MESSAGE);
    return this.answer(this.scriptedAppleResult, null);
  }

  private signIn(): AuthResult {
    this.signInCount++;
    if (!this.signInAllowed) return AuthResults.notConfigured();
    return this.answer(this.scriptedResult, this.scriptedProblem);
  }

  private answer(r: AuthResult | null, problem: string | null): AuthResult {
    if (r !== null) {
      if (r.kind === 'Error') this.problem.value = problem ?? r.message;
      if (r.kind === 'Success') {
        this.problem.value = null;
        this.user.value = r.user;
      }
      return r;
    }
    this.problem.value = null;
    this.user.value = this.demoUser;
    return AuthResults.success(this.demoUser);
  }
}

/** No cloud: the database is the whole truth. Reports SignedOut until a test sets something else. */
export class FakeSyncService implements SyncService {
  private readonly state: MutableStateFlow<SyncStatus>;
  readonly status: StateFlow<SyncStatus>;
  private isStarted = false;
  private syncCount = 0;

  constructor(o: { initial?: SyncStatus } = {}) {
    this.state = new MutableStateFlow<SyncStatus>(o.initial ?? SyncStatuses.signedOut, SyncStatuses.equals);
    this.status = this.state.asStateFlow();
  }

  get started(): boolean {
    return this.isStarted;
  }

  get syncCalls(): number {
    return this.syncCount;
  }

  async syncNow(): Promise<boolean> {
    this.syncCount++;
    return this.state.value.kind !== 'Error' && this.state.value.kind !== 'Offline';
  }

  start(): void {
    this.isStarted = true;
  }

  stop(): void {
    this.isStarted = false;
  }

  setStatus(value: SyncStatus): void {
    this.state.value = value;
  }
}

/** `date.withDayOfMonth(1).plusMonths(1)`: day 1 exists in every month, so plusMonths never has to clamp. */
const firstOfNextMonth = (d: LocalDate): LocalDate => (d.month === 12 ? LocalDate.of(d.year + 1, 1, 1) : LocalDate.of(d.year, d.month + 1, 1));

/** Offline stand-in for the server AI: answers every kind with a short canned line and counts asks against limit. */
export class FakeAiGateway implements AiGateway {
  limit: number;
  plus: boolean;
  private readonly today: () => LocalDate;
  private usedCount = 0;
  readonly asked: [AiKind, string][] = [];

  constructor(o: { limit?: number; plus?: boolean; today?: () => LocalDate } = {}) {
    this.limit = o.limit ?? 20;
    this.plus = o.plus ?? false;
    this.today = o.today ?? (() => LocalDate.now());
  }

  get used(): number {
    return this.usedCount;
  }

  async ask(kind: AiKind, payload: string): Promise<AiResult> {
    const resets = firstOfNextMonth(this.today());
    if (!this.plus && this.usedCount >= this.limit) {
      return AiResults.limitReached(`You've used this month's ${this.limit} AI helps. They come back on the 1st.`, resets);
    }
    this.usedCount++;
    this.asked.push([kind, payload]);
    // Kotlin `kind.name.lowercase()`: the enum names are ASCII.
    return AiResults.ok(`(demo) ${kind.toLowerCase()} ok`, this.plus ? null : (this.limit - this.usedCount) | 0);
  }

  async remaining(): Promise<AiQuota> {
    return aiQuota(this.usedCount, this.limit, firstOfNextMonth(this.today()), this.plus);
  }
}

/** Not on Plus unless a test says so. */
export class FakeEntitlementService implements EntitlementService {
  private readonly state: MutableStateFlow<Entitlement>;
  readonly plus: StateFlow<Entitlement>;

  constructor(o: { initial?: Entitlement } = {}) {
    this.state = new MutableStateFlow<Entitlement>(o.initial ?? ENTITLEMENT_NONE, entitlementEquals);
    this.plus = this.state.asStateFlow();
  }

  async refresh(): Promise<void> {}

  setEntitlement(value: Entitlement): void {
    this.state.value = value;
  }

  grant(source: EntitlementSource = 'PLAY'): void {
    this.state.value = entitlement(source);
  }
}

const subscriptionEquals = (a: PlaySubscription | null, b: PlaySubscription | null): boolean =>
  a === b ||
  (a !== null && b !== null && a.productId === b.productId && a.purchaseToken === b.purchaseToken && a.autoRenewing === b.autoRenewing && a.acknowledged === b.acknowledged);

/** Play unavailable by default (no product, purchase answers Unavailable). available = true gives a demo offer and a
 * purchase that succeeds immediately. */
export class FakeBillingGateway implements BillingGateway {
  available: boolean;
  private readonly sub = new MutableStateFlow<PlaySubscription | null>(null, subscriptionEquals);
  readonly activeSubscription: StateFlow<PlaySubscription | null> = this.sub.asStateFlow();

  constructor(o: { available?: boolean } = {}) {
    this.available = o.available ?? false;
  }

  async plusOffer(): Promise<PlusOffer | null> {
    return this.available ? plusOffer(PLUS_PRODUCT_ID, '$2.99', 'P1M') : null;
  }

  checkOffer(): Promise<OfferCheck> {
    return checkOfferDefault(this);
  }

  async launchPurchase(_host: UiHost): Promise<PurchaseResult> {
    if (!this.available) return { kind: 'Unavailable', message: "Coquina Plus isn't on sale yet." };
    if (this.sub.value !== null) return { kind: 'AlreadyOwned' };
    const s = playSubscription(PLUS_PRODUCT_ID, 'fake-token', true, true);
    this.sub.value = s;
    return { kind: 'Purchased', subscription: s };
  }

  async refresh(): Promise<void> {}
}

/** A UiHost for tests (Kotlin `object FakeUiHost`). */
export const FakeUiHost: UiHost = Object.freeze({ toString: () => 'FakeUiHost' });

/** Stand-in for Kroger's Cart/Products APIs (they need a server-side client secret). Prices are made up. */
export class FakeKroger implements GroceryStoreService {
  readonly storeName = 'Kroger (demo)';

  /** `items.size * 289` in Kotlin Int arithmetic. */
  async estimateTotalCents(items: readonly string[]): Promise<number | null> {
    return items.length === 0 ? null : Math.imul(items.length, 289);
  }

  async aisleFor(_itemName: string): Promise<string | null> {
    return null;
  }

  async sendToCart(_items: readonly string[]): Promise<boolean> {
    return false;
  }
}
