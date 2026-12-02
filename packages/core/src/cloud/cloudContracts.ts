// Port of coquina_flutter lib/domain/cloud_contracts.dart (Kotlin CloudContracts.kt): the milestone-2 contracts
// (sign-in, sync, server AI, Plus entitlement, Play Billing, grocery store). Real implementations live in the app; fakes
// keep tests and the signed-out, offline app working. Sealed Kotlin types are `{kind}` unions; StateFlow is
// kotlin/stateFlow.ts; java.time.LocalDate is kotlin/time.ts.
import type { LocalDate } from '../kotlin/time';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';

/** Opaque handle to whatever the platform needs to show system UI (the sign-in sheet, the purchase sheet). */
export type UiHost = unknown;

// ---------------------------------------------------------------------------------------------- Auth

/** The signed-in person, as Firebase Auth reports them. */
export interface AuthUser {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly photoUrl: string | null;
}

export const authUser = (uid: string, email: string | null, displayName: string | null, photoUrl: string | null): AuthUser => ({
  uid,
  email,
  displayName,
  photoUrl,
});

export const authUserEquals = (a: AuthUser | null, b: AuthUser | null): boolean =>
  a === b || (a !== null && b !== null && a.uid === b.uid && a.email === b.email && a.displayName === b.displayName && a.photoUrl === b.photoUrl);

export const authUserToString = (u: AuthUser): string =>
  `AuthUser(uid=${u.uid}, email=${u.email ?? 'null'}, displayName=${u.displayName ?? 'null'}, photoUrl=${u.photoUrl ?? 'null'})`;

/** Cancelled = the person closed the sheet (say nothing). NotConfigured = sign-in is not set up in this build. Error's
 * message is plain English, safe to show, never a token. */
export type AuthResult =
  | { readonly kind: 'Success'; readonly user: AuthUser }
  | { readonly kind: 'Cancelled' }
  | { readonly kind: 'NotConfigured'; readonly message: string }
  | { readonly kind: 'Error'; readonly message: string };

export const AUTH_NOT_CONFIGURED_MESSAGE = 'Google sign-in is being set up. Everything else works without an account.';
/** Phase 7 (iPhone): shown while Sign in with Apple is not ready in this build. */
export const APPLE_NOT_CONFIGURED_MESSAGE = 'Sign in with Apple is being set up. Everything else works without an account.';

export const AuthResults = {
  success: (user: AuthUser): AuthResult => ({ kind: 'Success', user }),
  cancelled: { kind: 'Cancelled' } as AuthResult,
  notConfigured: (message: string = AUTH_NOT_CONFIGURED_MESSAGE): AuthResult => ({ kind: 'NotConfigured', message }),
  error: (message: string): AuthResult => ({ kind: 'Error', message }),
  toString(r: AuthResult): string {
    switch (r.kind) {
      case 'Success':
        return `Success(user=${authUserToString(r.user)})`;
      case 'Cancelled':
        return 'Cancelled';
      case 'NotConfigured':
        return `NotConfigured(message=${r.message})`;
      case 'Error':
        return `Error(message=${r.message})`;
    }
  },
};

/** Todd's change (1.0.23): the fixed messages "Reviewer sign-in" shows. Never the raw error, the email or the password. */
export const EmailSignInMessages = {
  NO_MATCH: "That email and password don't match.",
  BAD_EMAIL: 'Check the email address.',
  TOO_MANY_TRIES: 'Too many tries. Wait a minute and try again.',
  OFFLINE: "No connection. Try again when you're online.",
  DISABLED: 'This account is turned off.',
  GENERIC: "Sign-in didn't work. Try again in a moment.",
  NOT_SET_UP: "Reviewer sign-in isn't set up in this version of the app.",
} as const;

/** Signing in is optional: every offline feature works with signedInUser.value === null. */
export interface AuthService {
  readonly signedInUser: StateFlow<AuthUser | null>;
  /** True when Google sign-in can actually be attempted. */
  readonly googleSignInAvailable: boolean;
  signInWithGoogle(host: UiHost): Promise<AuthResult>;
  /** Signs in with a Google id token obtained elsewhere (emulator tests pass a fake unsigned token). */
  signInWithGoogleIdToken(idToken: string): Promise<AuthResult>;
  /** Phase 7 (iPhone): true when "Continue with Apple" should be offered (iOS builds with Firebase). */
  readonly appleSignInAvailable: boolean;
  signInWithApple(host: UiHost): Promise<AuthResult>;
  /** Todd's change (1.0.23): "Reviewer sign-in", email + password only. Never throws; errors are EmailSignInMessages. */
  signInWithEmailAndPassword(email: string, password: string): Promise<AuthResult>;
  signOut(): Promise<void>;
  /** Short, sanitised text of the last sign-in failure, or null. Never a token or an email address. */
  readonly lastSignInProblem: StateFlow<string | null>;
}

const NO_PROBLEM = new MutableStateFlow<string | null>(null).asStateFlow();

/** Kotlin's default members of AuthService, for an implementation to spread in. */
export const AuthServiceDefaults = {
  appleSignInAvailable: false,
  signInWithApple: async (_host: UiHost): Promise<AuthResult> => AuthResults.notConfigured(APPLE_NOT_CONFIGURED_MESSAGE),
  signInWithEmailAndPassword: async (_email: string, _password: string): Promise<AuthResult> => AuthResults.notConfigured(EmailSignInMessages.NOT_SET_UP),
  lastSignInProblem: NO_PROBLEM,
};

/** Kept from milestone 1 (Library avatar). A snapshot: listen to signedInUser in new code. */
export const signedInUserName = (auth: AuthService): string | null => {
  const u = auth.signedInUser.value;
  return u === null ? null : (u.displayName ?? u.email);
};

// ---------------------------------------------------------------------------------------------- Sync

/** SignedOut = nobody signed in, the database is the whole truth. Pending = count local changes waiting in the outbox. */
export type SyncStatus =
  | { readonly kind: 'SignedOut' }
  | { readonly kind: 'Idle' }
  | { readonly kind: 'Pending'; readonly count: number }
  | { readonly kind: 'Syncing' }
  | { readonly kind: 'Offline' }
  | { readonly kind: 'Error'; readonly message: string };

export const SyncStatuses = {
  signedOut: { kind: 'SignedOut' } as SyncStatus,
  idle: { kind: 'Idle' } as SyncStatus,
  pending: (count: number): SyncStatus => ({ kind: 'Pending', count }),
  syncing: { kind: 'Syncing' } as SyncStatus,
  offline: { kind: 'Offline' } as SyncStatus,
  error: (message: string): SyncStatus => ({ kind: 'Error', message }),
  equals: (a: SyncStatus, b: SyncStatus): boolean => JSON.stringify(a) === JSON.stringify(b),
  toString(s: SyncStatus): string {
    if (s.kind === 'Pending') return `Pending(count=${s.count})`;
    if (s.kind === 'Error') return `Error(message=${s.message})`;
    return s.kind;
  },
};

export interface SyncService {
  readonly status: StateFlow<SyncStatus>;
  /** Push the outbox and pull remote changes once. True when everything got through (or there was nothing to do). */
  syncNow(): Promise<boolean>;
  /** Begin listening (a user signs in, or at app start if one already is). Idempotent. */
  start(): void;
  /** Stop listening (sign-out, or tests). Idempotent. */
  stop(): void;
}

// ---------------------------------------------------------------------------------------------- AI

/** What the server-side AI is asked to do, by Kotlin enum name, in Kotlin's declaration order. */
export const AI_KINDS = [
  'CLEAN_UP',
  'SIMPLIFY',
  'SUGGEST_TAGS',
  'SUBSTITUTE',
  'FILL_WEEK',
  'MEAL_TRAIN_IDEAS',
  'ASK',
  'ORGANIZE',
  'TIDY',
  /** 1.0.10: read photos of a handwritten card or a cookbook page (2 actions; 3 for three photos while on Opus). */
  'SCAN',
  /** 1.0.11: work out an unknown import file format once. */
  'LEARN_FORMAT',
  /** 1.0.21: "Adapt to my preferences" (2 actions while it runs on Opus, 1 on Sonnet: ActionCosts). */
  'ADAPT',
  /** 1.0.22: Save of a "partly" Adapt answer: the Adapt price, no model call. */
  'ADAPT_SAVE',
  /** 1.0.38: batch Clean up, up to 6 recipes per call. Last, so the older kinds keep their places. */
  'TIDY_BATCH',
  /** Todd 2026-12-01 (item 8): Standardize one recipe's ingredient list (1 use). */
  'STANDARDIZE',
  /** Todd 2026-12-01 (collector build plan): "File these for me", nested collections (3 uses per 20 recipes). */
  'FILE_COLLECTIONS',
  /** Todd 2026-12-01 (collector build plan): the comparison lab's "What makes each one different?" (1 use). */
  'COMPARE',
  /** Todd 2026-12-01: the barcode scanner's "Read the label": one photo, the item's name back (0 actions). */
  'LABEL',
] as const;
export type AiKind = (typeof AI_KINDS)[number];
export const aiKindFromWire = (w: string): AiKind | null => ((AI_KINDS as readonly string[]).includes(w) ? (w as AiKind) : null);

export type EntitlementSource = 'NONE' | 'PLAY' | 'FAMILY';
export const entitlementSourceFromWire = (w: string): EntitlementSource | null => (w === 'NONE' || w === 'PLAY' || w === 'FAMILY' ? w : null);

export interface AiQuota {
  readonly used: number;
  readonly limit: number;
  readonly resetsOn: LocalDate | null;
  readonly plus: boolean;
  /** Why the server counts this person as Plus (getQuota's `source`). Null when the server didn't say. */
  readonly plusSource: EntitlementSource | null;
  /** getQuota's soft daily cap (UTC day). Null when the server didn't say. */
  readonly usedToday: number | null;
  readonly dailyLimit: number | null;
  /** 1.0.13: advanced feature actions left (bought packs; the server's ledger). Null = a server from before the ledger.
   * Since 2026-12-02 it is every action the person can spend: pack actions plus one-time starter actions. */
  readonly balance: number | null;
  /** 2026-12-02: one-time free starter actions left (getQuota starterBalance), part of balance. Null = the server didn't say. */
  readonly starterBalance: number | null;
  /** 2026-12-02: the server kinds the starter covers today (getQuota starterKinds, from the model each kind runs on). */
  readonly starterKinds: readonly string[] | null;
  /** 2026-12-02: this month's starter pool is used up; starter actions rest until this ISO date (getQuota). */
  readonly starterPausedUntil: string | null;
  /** AI economics review (2026-12-02): getQuota's `costs`, actions per request by server kind ('adapt', 'scan', ...),
   * priced on the model each runs on right now. Absent = a server from before it (ActionCosts.defaults apply). */
  readonly costs?: Readonly<Record<string, number>>;
}

/**
 * AI economics review (Todd 2026-12-02, "your recommendations"): what a feature costs in actions, shown before the tap
 * ("Adapt: 2 actions"). The server is the source of truth (getQuota `costs`, from the model each kind runs on, so a
 * switch in its config/ai changes the price with no app update); these defaults are its prices when it doesn't say.
 * One place to retune: functions/config.js ACTION_COSTS holds the same numbers.
 */
export const ACTION_COST_DEFAULTS = Object.freeze({
  simplify: 1,
  standardize: 1,
  compare: 1,
  tidy: 1,
  /** On Opus 5.5 until its side-by-side test passes on Sonnet 5.5 (then 1). */
  adapt: 2,
  /** Snap with up to two photos... */
  scan: 2,
  /** ...and with three (packs-only economics 2026-12-02: 3 on Opus; the same as `scan` on Sonnet). */
  scan3: 3,
  /** Learning an import file's layout: free (still needs a bought pack). */
  learnformat: 0,
});
export type PricedKind = keyof typeof ACTION_COST_DEFAULTS;

export const ActionCosts = {
  defaults: ACTION_COST_DEFAULTS,
  /** Actions one [kind] request costs: the server's price in [q], else the default. */
  of(q: AiQuota | null | undefined, kind: PricedKind): number {
    const n = q?.costs?.[kind];
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : ACTION_COST_DEFAULTS[kind];
  },
  /** "free", "1 action", "2 actions". */
  words: (n: number): string => (n <= 0 ? 'free' : n === 1 ? '1 action' : `${n} actions`),
  /** Snap's price before the tap: "2 actions (3 for three photos)", or "2 actions" when three photos cost the same. */
  snapWords(q: AiQuota | null | undefined): string {
    const two = ActionCosts.of(q, 'scan');
    const three = ActionCosts.of(q, 'scan3');
    return three === two ? ActionCosts.words(two) : `${ActionCosts.words(two)} (${three} for three photos)`;
  },
  /** Actions a Snap of [photos] photos costs (the server's prices; it decides). */
  snap: (q: AiQuota | null | undefined, photos: number): number => ActionCosts.of(q, photos >= 3 ? 'scan3' : 'scan'),
  /** getQuota's `costs`, kept only as whole numbers of 0 or more under lowercase kind names; undefined when none. */
  fromWire(v: unknown): Readonly<Record<string, number>> | undefined {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const out: Record<string, number> = {};
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
      if (/^[a-z][a-z0-9]{0,31}$/.test(k) && typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 1000) out[k] = n;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  },
};

export const aiQuota = (
  used: number,
  limit: number,
  resetsOn: LocalDate | null,
  plus: boolean,
  f: {
    plusSource?: EntitlementSource | null;
    usedToday?: number | null;
    dailyLimit?: number | null;
    balance?: number | null;
    starterBalance?: number | null;
    starterKinds?: readonly string[] | null;
    starterPausedUntil?: string | null;
    costs?: Readonly<Record<string, number>>;
  } = {},
): AiQuota => ({
  used,
  limit,
  resetsOn,
  plus,
  plusSource: f.plusSource ?? null,
  usedToday: f.usedToday ?? null,
  dailyLimit: f.dailyLimit ?? null,
  balance: f.balance ?? null,
  starterBalance: f.starterBalance ?? null,
  starterKinds: f.starterKinds ?? null,
  starterPausedUntil: f.starterPausedUntil ?? null,
  ...(f.costs !== undefined ? { costs: f.costs } : {}),
});

const sameCosts = (a: Readonly<Record<string, number>> | undefined, b: Readonly<Record<string, number>> | undefined): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

const ktN = (v: unknown): string => (v === null || v === undefined ? 'null' : String(v));

export const AiQuotas = {
  /** The server keeps an action ledger (getQuota sent `balance`). */
  ledger: (q: AiQuota): boolean => q.balance !== null,
  /** On the family allowlist (never spends actions). */
  family: (q: AiQuota): boolean => q.plus && q.plusSource === 'FAMILY',
  /** `(limit - used).coerceAtLeast(0)` in 32-bit Int arithmetic, as Kotlin does it. */
  remaining: (q: AiQuota): number => Math.max((q.limit - q.used) | 0, 0),
  /** 2026-12-02: actions a request of server kind [serverKind] can spend: pack actions, plus the starter's when it covers
   * that kind. When the server didn't list what the starter covers, all of balance (the server decides either way). */
  spendableFor: (q: AiQuota, serverKind: string): number => {
    const all = Math.max(q.balance ?? 0, 0);
    const starter = Math.max(q.starterBalance ?? 0, 0);
    if (q.starterKinds === null || starter === 0) return all;
    return q.starterKinds.includes(serverKind) ? all : Math.max(all - starter, 0);
  },
  /** Helps left today, or null when the daily numbers are unknown. */
  remainingToday: (q: AiQuota): number | null =>
    q.usedToday !== null && q.dailyLimit !== null ? Math.max((q.dailyLimit - q.usedToday) | 0, 0) : null,
  equals: (a: AiQuota | null, b: AiQuota | null): boolean =>
    a === b ||
    (a !== null &&
      b !== null &&
      a.used === b.used &&
      a.limit === b.limit &&
      (a.resetsOn === null ? b.resetsOn === null : b.resetsOn !== null && a.resetsOn.equals(b.resetsOn)) &&
      a.plus === b.plus &&
      a.plusSource === b.plusSource &&
      a.usedToday === b.usedToday &&
      a.dailyLimit === b.dailyLimit &&
      a.balance === b.balance &&
      a.starterBalance === b.starterBalance &&
      (a.starterKinds ?? []).join() === (b.starterKinds ?? []).join() &&
      a.starterPausedUntil === b.starterPausedUntil &&
      sameCosts(a.costs, b.costs)),
  toString: (q: AiQuota): string =>
    `AiQuota(used=${q.used}, limit=${q.limit}, resetsOn=${ktN(q.resetsOn)}, plus=${q.plus}, plusSource=${ktN(q.plusSource)}, ` +
    `usedToday=${ktN(q.usedToday)}, dailyLimit=${ktN(q.dailyLimit)}${q.balance === null ? '' : `, balance=${q.balance}`})`,
};

/** Ok: text is the model's answer (often JSON); remaining = asks left, if known; counted false (1.0.36) when the server
 * gave the use back; givenBack (1.0.38) = recipes a batch Clean up left unchanged. LimitReached.outOfActions (1.0.13) =
 * the ledger refused; its balance (2026-12-02) = the actions the server says are left (a request can cost more than one,
 * so "not enough" is not always "none left"). Error.reason/detail (1.0.22) = the server's refusal reason ('notAdaptable',
 * 'consent', ...). */
export type AiResult =
  | { readonly kind: 'Ok'; readonly text: string; readonly remaining: number | null; readonly counted: boolean; readonly givenBack: number; readonly brand?: string; readonly category?: string }
  | { readonly kind: 'LimitReached'; readonly message: string; readonly resetsOn: LocalDate | null; readonly outOfActions: boolean; readonly balance?: number }
  | { readonly kind: 'Error'; readonly message: string; readonly reason: string | null; readonly detail: string | null };

export const AiResults = {
  ok: (text: string, remaining: number | null, f: { counted?: boolean; givenBack?: number; brand?: string; category?: string } = {}): AiResult => ({
    kind: 'Ok',
    text,
    remaining,
    counted: f.counted ?? true,
    givenBack: f.givenBack ?? 0,
    // The `label` kind's brand (the server sends it beside `text`); left out when there is none, as an older server.
    ...(f.brand !== undefined && f.brand !== '' ? { brand: f.brand } : {}),
    // The label read's pantry category (Todd 2026-12-01); "" (unsure) and an older server leave it out.
    ...(f.category !== undefined && f.category !== '' ? { category: f.category } : {}),
  }),
  limitReached: (message: string, resetsOn: LocalDate | null, outOfActions = false, balance: number | null = null): AiResult => ({
    kind: 'LimitReached',
    message,
    resetsOn,
    outOfActions,
    ...(balance !== null ? { balance } : {}),
  }),
  error: (message: string, f: { reason?: string | null; detail?: string | null } = {}): AiResult => ({
    kind: 'Error',
    message,
    reason: f.reason ?? null,
    detail: f.detail ?? null,
  }),
  toString(r: AiResult): string {
    switch (r.kind) {
      case 'Ok':
        return `Ok(text=${r.text}, remaining=${ktN(r.remaining)})`;
      case 'LimitReached':
        return `LimitReached(message=${r.message}, resetsOn=${ktN(r.resetsOn)})`;
      case 'Error':
        return `Error(message=${r.message})`;
    }
  },
};

/** Server AI (Cloud Functions callables, counted per user). Offline/signed-out callers fall back to RecipeAi. */
export interface AiGateway {
  /** payload is the kind-specific JSON request body. */
  ask(kind: AiKind, payload: string): Promise<AiResult>;
  /** Current quota, or null when unknown (signed out / offline). */
  remaining(): Promise<AiQuota | null>;
}

// ---------------------------------------------------------------------------------------------- Plus

export interface Entitlement {
  readonly source: EntitlementSource;
  /** Epoch millis, when known. */
  readonly expiresAt: number | null;
}
export const entitlement = (source: EntitlementSource = 'NONE', expiresAt: number | null = null): Entitlement => ({ source, expiresAt });
export const ENTITLEMENT_NONE: Entitlement = entitlement();
export const entitlementActive = (e: Entitlement): boolean => e.source !== 'NONE';
export const entitlementEquals = (a: Entitlement, b: Entitlement): boolean => a.source === b.source && a.expiresAt === b.expiresAt;
export const entitlementToString = (e: Entitlement): string => `Entitlement(source=${e.source}, expiresAt=${ktN(e.expiresAt)})`;

/** Is this person on Coquina Plus, through their own Play subscription or a family member's? */
export interface EntitlementService {
  readonly plus: StateFlow<Entitlement>;
  /** Re-read from Play / the server. */
  refresh(): Promise<void>;
}

export interface PlusOffer {
  readonly productId: string;
  /** Localised, e.g. "$2.99". */
  readonly priceText: string;
  /** ISO-8601 period, e.g. "P1M". */
  readonly billingPeriod: string;
}
export const plusOffer = (productId: string, priceText: string, billingPeriod: string): PlusOffer => ({ productId, priceText, billingPeriod });
export const plusOfferToString = (o: PlusOffer): string =>
  `PlusOffer(productId=${o.productId}, priceText=${o.priceText}, billingPeriod=${o.billingPeriod})`;

export interface PlaySubscription {
  readonly productId: string;
  /** Never logged or shown; the server verifies it. */
  readonly purchaseToken: string;
  readonly autoRenewing: boolean;
  readonly acknowledged: boolean;
}
export const playSubscription = (productId: string, purchaseToken: string, autoRenewing: boolean, acknowledged: boolean): PlaySubscription => ({
  productId,
  purchaseToken,
  autoRenewing,
  acknowledged,
});

/** Unavailable = billing not available (no Play Store, not signed in to Play, product not set up yet). */
export type PurchaseResult =
  | { readonly kind: 'Purchased'; readonly subscription: PlaySubscription }
  | { readonly kind: 'Cancelled' }
  | { readonly kind: 'AlreadyOwned' }
  | { readonly kind: 'Unavailable'; readonly message: string }
  | { readonly kind: 'Error'; readonly message: string };

/** What Google Play said about the Plus product. NotOnSale = Play answered, the product isn't active. Unreachable =
 * Play couldn't be asked (offline, service error); message is safe to show. */
export type OfferCheck =
  | { readonly kind: 'OnSale'; readonly offer: PlusOffer }
  | { readonly kind: 'NotOnSale' }
  | { readonly kind: 'Unreachable'; readonly message: string };

export const PLUS_PRODUCT_ID = 'coquina_plus';

export interface BillingGateway {
  /** The current active "coquina_plus" subscription on this device's Play account, or null. */
  readonly activeSubscription: StateFlow<PlaySubscription | null>;
  /** Price for the Plus screen, or null when Play is unavailable / the product isn't published. */
  plusOffer(): Promise<PlusOffer | null>;
  /** Like plusOffer but tells "not on sale yet" from "couldn't reach Google Play". See checkOfferDefault. */
  checkOffer(): Promise<OfferCheck>;
  /** Shows the purchase sheet from host. */
  launchPurchase(host: UiHost): Promise<PurchaseResult>;
  /** Re-query purchases (app start, return from Play). */
  refresh(): Promise<void>;
}

/** Kotlin's default checkOffer: a null offer reads as not on sale. */
export async function checkOfferDefault(billing: Pick<BillingGateway, 'plusOffer'>): Promise<OfferCheck> {
  const offer = await billing.plusOffer();
  return offer !== null ? { kind: 'OnSale', offer } : { kind: 'NotOnSale' };
}

// ---------------------------------------------------------------------------------------------- Grocery store

/** Where the person shops; picked in first run, changeable in Account. Default KROGER. Stored by its Kotlin name. */
export type GroceryStorePreference = 'KROGER' | 'MEIJER' | 'INSTACART';
export const GROCERY_STORE_LABELS: Readonly<Record<GroceryStorePreference, string>> = { KROGER: 'Kroger', MEIJER: 'Meijer', INSTACART: 'Instacart' };
export const groceryStorePreferenceFromWire = (w: string): GroceryStorePreference | null =>
  w === 'KROGER' || w === 'MEIJER' || w === 'INSTACART' ? w : null;

export const OfferChecks = {
  toString(c: OfferCheck): string {
    if (c.kind === 'OnSale') return `OnSale(offer=${plusOfferToString(c.offer)})`;
    if (c.kind === 'Unreachable') return `Unreachable(message=${c.message})`;
    return 'NotOnSale';
  },
};

export const PurchaseResults = {
  toString(r: PurchaseResult): string {
    switch (r.kind) {
      case 'Purchased':
        return (
          `Purchased(subscription=PlaySubscription(productId=${r.subscription.productId}, purchaseToken=${r.subscription.purchaseToken}, ` +
          `autoRenewing=${r.subscription.autoRenewing}, acknowledged=${r.subscription.acknowledged}))`
        );
      case 'Unavailable':
        return `Unavailable(message=${r.message})`;
      case 'Error':
        return `Error(message=${r.message})`;
      default:
        return r.kind;
    }
  },
};

/** Kroger / Instacart / Walmart. Kroger needs a server-side secret, so milestone 1 is a fake (Contracts.kt). */
export interface GroceryStoreService {
  readonly storeName: string;
  estimateTotalCents(items: readonly string[]): Promise<number | null>;
  aisleFor(itemName: string): Promise<string | null>;
  sendToCart(items: readonly string[]): Promise<boolean>;
}
