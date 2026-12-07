// Port of coquina_flutter lib/services/billing/packs.dart and lib/features/plus/plus_controller.dart (app 1.0.13;
// Todd 2026-11-26: "Free with feature packs. Billing from day 1", then "No free actions. Do a demo of a recipe").
// The app is free; advanced features run on actions, sold as consumable packs on Google Play and the App Store through
// RevenueCat. The balance lives on the server (users/{uid}/entitlements/actions, written only by the RevenueCat
// webhook and aiRequest); the app never writes it.
//
// PackStore is the seam: UnavailablePackStore while RevenueCat keys or store products are not set up, so the screen
// shows a calm "not available yet" and nothing can be bought.
import { AiQuotas, type AiQuota, type AuthService } from '../cloud/cloudContracts';
import type { Closeable } from '../cooktogether/cookTogether';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { countNoun } from '../misc/words';

/** The three packs (the same product ids on both stores; functions/config.js ACTION_PACKS). */
export interface ActionPack {
  readonly productId: string;
  readonly actions: number;
  readonly label: string;
  readonly bestValue: boolean;
}

export const ACTION_PACKS: readonly ActionPack[] = [
  { productId: 'coquina_pack_75', actions: 75, label: 'Small pack', bestValue: false },
  { productId: 'coquina_pack_175', actions: 175, label: 'Medium pack', bestValue: false },
  { productId: 'coquina_pack_400', actions: 400, label: 'Large pack', bestValue: true },
];

export const actionPackOfProduct = (id: string): ActionPack | null => ACTION_PACKS.find((p) => p.productId === id) ?? null;

export interface PackOffer {
  readonly pack: ActionPack;
  /** The store's own localised price ("$4.99", "4,99 €"). */
  readonly priceText: string;
}

export type PackBuyResult =
  | { readonly kind: 'Bought'; readonly pack: ActionPack }
  | { readonly kind: 'Cancelled' }
  /** The store says the payment is waiting (a parent's approval, a slow card): the actions come when it clears. */
  | { readonly kind: 'Pending' }
  | { readonly kind: 'Failed'; readonly message: string };

export interface PackStore {
  /** Whether this build can sell at all (keys set). False = "not available yet". */
  readonly configured: boolean;
  /** The packs on sale with their store prices, or null when the store could not be asked or has none set up. */
  offers(): Promise<PackOffer[] | null>;
  /** Buys pack for the signed-in person (the store sheet shows). The server credits the actions. */
  buy(pack: ActionPack): Promise<PackBuyResult>;
  /** Sign-in changed: purchases from now on belong to uid (the RevenueCat app user id = the Firebase uid). */
  identify(uid: string | null): Promise<void>;
}

export const PackWords = {
  notAvailable: "Packs aren't on sale yet. Advanced features will be available to buy soon.",
  signIn: 'Sign in (Settings) to buy actions. They stay with your account on every phone.',
  failed: "The purchase didn't finish. Nothing was charged.",
  pending: 'Your payment is waiting to go through. The actions arrive when it does.',
  offline: "Couldn't check your actions just now. Check your connection and try again.",
  thanks: 'Thank you! Your actions will show here in a moment.',
  added: (n: number): string => `Added ${n} actions. Thank you!`,
  /** Todd's change (1.0.27): the same line on the packs screen, the example and the consent sheet. */
  why:
    'Coquina is free. Advanced features are only the things that cost us money to run each time ' +
    'you use them, so we sell them in packs that never expire. No subscription, ever.',
  /** Todd's change (1.0.27): cloud backup comes with any pack. */
  backup: 'Packs also turn on cloud backup.',
  /** 2026-12-02: the family allowlist's balance line. Never "unlimited" (AI economics review). */
  family: 'Covered by your family',
  /** 2026-12-03: a family account that bought a pack (App Review buys one on the allowlisted reviewer account): the
   * bought actions are kept for later, so the purchase shows ("Covered by your family · 75 bought actions saved for later"). */
  familyBought: (n: number): string => `${PackWords.family} · ${countNoun(n, 'bought action')} saved for later`,
};

/**
 * 2026-12-02 (AI economics review, Todd: "your recommendations"): a one-time starter of free actions per person, granted
 * by the server after a verified sign-in (functions/lib/starter.js, config.js STARTER.actions). This number is only for
 * words shown before the server has answered; the server's getQuota (starterBalance) is what counts. Retune both together.
 */
export const STARTER_ACTIONS = 10;

/** Server kinds -> the feature names people know, in the order the packs screen lists them. learnformat has no button. */
const STARTER_FEATURES: readonly (readonly [readonly string[], string])[] = [
  // Simplify #10 (2026-12-07): the names people see now, fewer of them.
  [['tidy', 'tidybatch', 'organize', 'filecollections'], 'Tidy up'],
  [['simplify', 'standardize'], 'Make it simpler'],
  [['compare'], 'Compare'],
  [['adapt'], 'Adapt'],
  [['scan'], 'Read a photo'],
];

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "a", "a and b", "a, b and c". */
const andList = (xs: readonly string[]): string =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]!}`;

export const StarterWords = {
  /** Before sign-in (or before the server answered): honest, once per person, never "unlimited". */
  offer: `Every person gets ${STARTER_ACTIONS} free actions to try, once, after signing in.`,
  /** The feature names the starter covers today, from getQuota's starterKinds. */
  features: (kinds: readonly string[]): string[] =>
    STARTER_FEATURES.filter(([ks]) => ks.some((k) => kinds.includes(k))).map(([, label]) => label),
  /** Under the balance: which of the actions are free starter ones and what they cover; null when there are none. */
  line(q: AiQuota | null): string | null {
    const n = q?.starterBalance ?? 0;
    if (q === null || n <= 0) return null;
    // This month's free allowance for everyone is used up: they rest, nothing is lost (functions/lib/starter.js).
    if (q.starterPausedUntil !== null) {
      const [, m, d] = q.starterPausedUntil.split('-').map(Number) as [number, number, number];
      const when = `${MONTH_NAMES[(m - 1 + 12) % 12]!} ${d}`;
      return `${n === 1 ? 'Your free action is' : `Your ${n} free actions are`} resting until ${when}: this month's free allowance is used up. They don't expire.`;
    }
    const what = q.starterKinds === null ? [] : StarterWords.features(q.starterKinds);
    const free = n === 1 ? '1 is a free action to try' : `${n} are free actions to try`;
    const all = (q.balance ?? 0) <= n;
    const head = all ? (n === 1 ? 'This is a free action to try' : `These are free actions to try`) : `Of these, ${free}`;
    return what.length > 0 ? `${head}, for ${andList(what)}. Other features need a pack.` : `${head}.`;
  },
};

/** Nothing to sell (no RevenueCat keys in this build, or a test). */
export const UnavailablePackStore: PackStore = {
  configured: false,
  offers: async () => null,
  buy: async () => ({ kind: 'Failed', message: PackWords.notAvailable }),
  identify: async () => {},
};

/** Tests: sells what it is given, records what was bought. */
export class FakePackStore implements PackStore {
  readonly configured = true;
  readonly bought: ActionPack[] = [];
  uid: string | null = null;
  result: PackBuyResult | null;
  private readonly list: PackOffer[] | null;

  constructor(f: { offers?: PackOffer[] | null; result?: PackBuyResult | null } = {}) {
    this.list = f.offers === undefined ? [
      { pack: ACTION_PACKS[0]!, priceText: '$4.99' },
      { pack: ACTION_PACKS[1]!, priceText: '$9.99' },
      { pack: ACTION_PACKS[2]!, priceText: '$19.99' },
    ] : f.offers;
    this.result = f.result ?? null;
  }
  async offers(): Promise<PackOffer[] | null> {
    return this.list;
  }
  async buy(pack: ActionPack): Promise<PackBuyResult> {
    this.bought.push(pack);
    return this.result ?? { kind: 'Bought', pack };
  }
  async identify(uid: string | null): Promise<void> {
    this.uid = uid;
  }
}

// ------------------------------------------------------------------------------------------------ the screen's state

export interface PacksUiState {
  readonly signedIn: boolean;
  readonly quota: AiQuota | null;
  readonly quotaChecked: boolean;
  readonly offers: readonly PackOffer[] | null;
  readonly offersChecked: boolean;
  /** The pack being bought, while its sheet is up. */
  readonly busy: ActionPack | null;
}

const EMPTY: PacksUiState = { signedIn: false, quota: null, quotaChecked: false, offers: null, offersChecked: false, busy: null };

export const PacksUi = {
  family: (s: PacksUiState): boolean => s.quota !== null && AiQuotas.family(s.quota),
  /** Bought (pack) actions held: the balance less any one-time starter actions the server says are in it. */
  bought: (q: AiQuota | null): number => Math.max((q?.balance ?? 0) - Math.max(q?.starterBalance ?? 0, 0), 0),
  /** The big line under "Your actions" (the app's packs screen; the website's actionsLine says the same). */
  balanceLine(s: PacksUiState): string {
    const balance = s.quota?.balance ?? null;
    if (!s.signedIn) return 'Sign in to use advanced features';
    if (PacksUi.family(s)) {
      const n = PacksUi.bought(s.quota);
      return n > 0 ? PackWords.familyBought(n) : PackWords.family;
    }
    if (!s.quotaChecked) return 'Checking…';
    if (balance === null) return s.quota === null ? "Couldn't check just now" : 'Not on sale yet';
    return balance === 1 ? '1 action left' : `${balance} actions left`;
  },
  /** Packs can be bought now: signed in, the server keeps a ledger, the store has the products. */
  canBuy: (s: PacksUiState): boolean => s.signedIn && s.quota !== null && AiQuotas.ledger(s.quota) && (s.offers?.length ?? 0) > 0,
  /** Why nothing can be bought (null when it can, or while still checking). */
  whyNot(s: PacksUiState): string | null {
    if (!s.offersChecked) return null;
    if (s.offers === null || s.offers.length === 0) return PackWords.notAvailable;
    if (!s.signedIn) return PackWords.signIn;
    if (s.quotaChecked && s.quota === null) return PackWords.offline;
    if (s.quotaChecked && s.quota !== null && !AiQuotas.ledger(s.quota)) return PackWords.notAvailable;
    return null;
  },
};

async function safely<T>(block: () => Promise<T | null>): Promise<T | null> {
  try {
    return await block();
  } catch {
    return null;
  }
}

/**
 * The balance comes from getQuota (the server's ledger). The packs are offered only when the server keeps a ledger:
 * against an older server a purchase could not be credited, so nothing is sold.
 */
export class PacksController {
  private readonly _state = new MutableStateFlow<PacksUiState>(EMPTY);
  private readonly sub: Closeable;
  private disposed = false;
  private run = 0;

  constructor(
    private readonly auth: AuthService,
    private readonly remaining: () => Promise<AiQuota | null>,
    private readonly store: PackStore,
    private readonly f: {
      onMessage: (message: string) => void;
      /** Any pack turns cloud backup on: ask the sync gate again once the ledger moved. */
      recheckGate?: () => void;
      pollEveryMs?: number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {
    let first = true;
    this.sub = auth.signedInUser.subscribe(() => {
      if (first) return void (first = false);
      void this.refresh();
    });
    void this.refresh();
  }

  get state(): StateFlow<PacksUiState> {
    return this._state;
  }

  private set(s: PacksUiState): void {
    if (!this.disposed) this._state.value = s;
  }

  /** Reads the balance and the store's packs again. */
  async refresh(): Promise<void> {
    const run = ++this.run;
    const signedIn = this.auth.signedInUser.value !== null;
    const was = this._state.value;
    this.set({ ...EMPTY, signedIn, offers: was.offers, offersChecked: was.offersChecked });
    const offers = safely(() => this.store.offers());
    const q = signedIn ? await safely(this.remaining) : null;
    const o = await offers;
    if (run !== this.run) return;
    this.set({ signedIn, quota: q, quotaChecked: true, offers: o, offersChecked: true, busy: null });
  }

  async buy(pack: ActionPack): Promise<void> {
    if (this._state.value.busy !== null) return;
    const uid = this.auth.signedInUser.value?.uid ?? null;
    if (uid === null) return this.f.onMessage(PackWords.signIn);
    const before = this._state.value.quota?.balance ?? 0;
    this.set({ ...this._state.value, busy: pack });
    let r: PackBuyResult;
    try {
      await this.store.identify(uid);
      r = await this.store.buy(pack);
    } catch {
      r = { kind: 'Failed', message: PackWords.failed };
    }
    if (this.disposed) return;
    const idle = (): PacksUiState => ({ ...this._state.value, signedIn: this.auth.signedInUser.value !== null, busy: null });
    switch (r.kind) {
      case 'Bought': {
        // The webhook credits the ledger a moment after the store tells RevenueCat: read it until it moves.
        const sleep = this.f.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
        let q: AiQuota | null = null;
        for (let i = 0; i < 10 && !this.disposed; i++) {
          q = await safely(this.remaining);
          if ((q?.balance ?? 0) >= before + pack.actions) break;
          await sleep(this.f.pollEveryMs ?? 2000);
        }
        try {
          this.f.recheckGate?.();
        } catch {
          // the gate asks again by itself later
        }
        if (this.disposed) return;
        this.set({ ...idle(), quota: q ?? this._state.value.quota, quotaChecked: true });
        this.f.onMessage((q?.balance ?? 0) >= before + pack.actions ? PackWords.added(pack.actions) : PackWords.thanks);
        return;
      }
      case 'Pending':
        this.set(idle());
        return this.f.onMessage(PackWords.pending);
      case 'Cancelled':
        return this.set(idle());
      case 'Failed':
        this.set(idle());
        return this.f.onMessage(r.message);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.sub.close();
  }
}
