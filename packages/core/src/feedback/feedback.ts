// Port of coquina_flutter lib/domain/feedback/feedback.dart and feedback_status.dart (Kotlin Feedback.kt; the status
// list is Todd's change 1.0.20), plus the two fakes in lib/domain/fakes/.
//
// In-app feedback (the lightbulb icon at the far right of every main tab's top bar). Each send is ONE Firestore doc in
// `feedback/{autoId}`: {type, message, screen, appVersion, device, os, uid|null, email|null, createdAt (server time),
// status "new"}. The rules (Claude/firebase/firestore.rules, function feedbackOk) accept exactly that key set and the
// sizes below, from anyone, signed in or not; nobody can change or delete it from a client. The limits MUST match.
import type { AuthUser } from '../cloud/cloudContracts';
import { kotlinIsBlank, kotlinTake, kotlinTrim } from '../kotlin/strings';

/** The `type` field: the Kotlin enum name; FEEDBACK_TYPES gives its wire value ("bug") and label. */
export type FeedbackType = 'BUG' | 'IDEA' | 'OTHER';
export const FEEDBACK_TYPES: Readonly<Record<FeedbackType, { readonly wire: string; readonly label: string }>> = {
  BUG: { wire: 'bug', label: 'Bug' },
  IDEA: { wire: 'idea', label: 'Idea' },
  OTHER: { wire: 'other', label: 'Other' },
};
export const FEEDBACK_TYPE_ORDER: readonly FeedbackType[] = ['BUG', 'IDEA', 'OTHER'];

/** Sizes and names shared with firestore.rules (feedbackOk) and tools/feedback-digest.js. */
export const FeedbackLimits = {
  MESSAGE_MAX: 2000,
  SCREEN_MAX: 100,
  APP_VERSION_MAX: 40,
  DEVICE_MAX: 100,
  OS_MAX: 40,
  COLLECTION: 'feedback',
  STATUS_NEW: 'new',
} as const;

/** What the phone knows about itself, filled in automatically (never typed by the person). */
export interface DeviceInfo {
  /** e.g. "0.2.3 (5)". */
  readonly appVersion: string;
  /** e.g. "Google Pixel 8". */
  readonly device: string;
  /** e.g. "Android 15 (API 35)". */
  readonly os: string;
}
export const deviceInfo = (appVersion: string, device: string, os: string): DeviceInfo => ({ appVersion, device, os });

export const FeedbackMessages = {
  EMPTY: 'Tell us a little about it first.',
  TOO_LONG: `That's over ${FeedbackLimits.MESSAGE_MAX} characters. Please shorten it a little.`,
  THANKS: 'Thanks, sent',
  NOT_CONFIGURED: "Feedback can't be sent from this copy of the app yet. Nothing was lost: please email app.support@coquina.cooking instead.",
  FAILED: "That didn't go through. Please try again in a minute.",
} as const;

export const FeedbackValidator = {
  /** Null = OK to send. Blank uses Kotlin's `isBlank()`; the length is in UTF-16 code units, like Kotlin's `length`. */
  problem(message: string): string | null {
    if (kotlinIsBlank(message)) return FeedbackMessages.EMPTY;
    if (message.length > FeedbackLimits.MESSAGE_MAX) return FeedbackMessages.TOO_LONG;
    return null;
  },
  isValid: (message: string): boolean => FeedbackValidator.problem(message) === null,
};

// A request for help with the person's own account, money, data or contact details: words that belong with us, not on
// a public board. Erring towards private is the safe side; the person can always untick it.
const SUPPORT_PATTERNS: readonly RegExp[] = [
  /\b(my|our) (account|subscription|purchase|payment|order|receipt|email|password|data)\b/i,
  /\b(sign(ed)?|log(ged)?)[ -]?(in|out)\b|\blogin\b|\bpassword\b|\blocked out\b/i,
  /\b(refund|refunds|refunded|charged|billing|billed|invoice|receipt|subscription|cancel my)\b/i,
  /\bdelete (my|our)\b|\bmy (personal )?(info|information|details)\b/i,
  /\b(can'?t|cannot|couldn'?t|unable to) (access|get into|open) (my|our)\b/i,
  /\b(my|our) (recipes?|photos?|data|list|plans?|pantry|account|packs?|actions)\b[^.!?\n]{0,30}\b(gone|missing|lost|disappeared|vanished|deleted)\b/i,
  /\b(help me|contact me|email me|call me|text me|get back to me|reply to me)\b/i,
  /[^\s@]+@[^\s@]+\.[a-z]{2,}/i,
  // A phone number, not a run of digits inside a longer one (a build stamp such as 202612021530).
  /(?:^|[^\d])(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/,
];

/**
 * Todd (2026-12-04): feedback from someone signed in is also posted as a public idea (after review). The sheet says so
 * BEFORE sending, and offers "Keep this private", which starts ticked when the message reads like a support request
 * (looksLikeSupport) until the person changes it. Private = the feedback doc only, exactly as before; nothing on the
 * board. The feedback doc itself is unchanged (firestore.rules feedbackOk), so the choice is not recorded in it.
 */
export const FeedbackPrivacy = {
  /** Shown above Send while signed in (app and website). */
  NOTICE: "Because you're signed in, what you write may also be posted on the public Ideas board after we review it, where others can read it and vote. Tick below to keep it between you and us.",
  KEEP_PRIVATE: "Keep this private (don't post to Ideas)",
  /** Under the box while it was ticked for the person because the message reads like a support request. */
  AUTO_PRIVATE: 'This looks like a request for help, so we will keep it private. Untick to post it to the Ideas board.',
  /** Under "Thanks, sent" when it was kept private. */
  KEPT_PRIVATE: 'Kept private: not posted to the Ideas board.',
  /** True when the message reads like a request for help with the person's own account, money, data or contact. */
  looksLikeSupport(message: string): boolean {
    return SUPPORT_PATTERNS.some((p) => p.test(message));
  },
  /** The box's state: the person's own choice once they have made one (non-null), else what the message suggests. */
  keepPrivate(choice: boolean | null, message: string): boolean {
    return choice ?? FeedbackPrivacy.looksLikeSupport(message);
  },
} as const;

/** The doc minus `createdAt`, which the sender sets to the server timestamp. */
export interface FeedbackPayload {
  readonly type: string;
  readonly message: string;
  readonly screen: string;
  readonly appVersion: string;
  readonly device: string;
  readonly os: string;
  readonly uid: string | null;
  readonly email: string | null;
  readonly status: string;
}

export const FeedbackPayloads = {
  /** Signed out (user null) = uid and email null. includeScreen false = screen "". Auto fields are clipped to the rules'
   * sizes so an odd device name can never get a send rejected. Throws when message is not valid (callers check
   * FeedbackValidator first). */
  build(type: FeedbackType, message: string, screen: string, includeScreen: boolean, device: DeviceInfo, user: AuthUser | null): FeedbackPayload {
    if (!FeedbackValidator.isValid(message)) throw new Error('invalid feedback message');
    const email = user?.email ?? null;
    return {
      type: FEEDBACK_TYPES[type].wire,
      message: kotlinTrim(message),
      screen: includeScreen ? kotlinTake(screen, FeedbackLimits.SCREEN_MAX) : '',
      appVersion: kotlinTake(device.appVersion, FeedbackLimits.APP_VERSION_MAX),
      device: kotlinTake(device.device, FeedbackLimits.DEVICE_MAX),
      os: kotlinTake(device.os, FeedbackLimits.OS_MAX),
      uid: user?.uid ?? null,
      // The rules compare with the sign-in token's email; a blank one is sent as null.
      email: email !== null && !kotlinIsBlank(email) ? email : null,
      status: FeedbackLimits.STATUS_NEW,
    };
  },
  /** Firestore fields (createdAt added by the sender). Keys must match the rules' exact key set, in this order. */
  toFields: (p: FeedbackPayload): Record<string, unknown> => ({
    type: p.type,
    message: p.message,
    screen: p.screen,
    appVersion: p.appVersion,
    device: p.device,
    os: p.os,
    uid: p.uid,
    email: p.email,
    status: p.status,
  }),
  toString: (p: FeedbackPayload): string =>
    `FeedbackPayload(type=${p.type}, message=${p.message}, screen=${p.screen}, appVersion=${p.appVersion}, ` +
    `device=${p.device}, os=${p.os}, uid=${p.uid ?? 'null'}, email=${p.email ?? 'null'}, status=${p.status})`,
};

/** Kotlin `sealed interface FeedbackSendResult`. Sent = written (or queued offline); show "Thanks, sent". */
export type FeedbackSendResult =
  | { readonly kind: 'Sent' }
  | { readonly kind: 'NotConfigured'; readonly message: string }
  | { readonly kind: 'Failed'; readonly message: string };

export const FeedbackSendResults = {
  sent: { kind: 'Sent' } as FeedbackSendResult,
  notConfigured: (message: string = FeedbackMessages.NOT_CONFIGURED): FeedbackSendResult => ({ kind: 'NotConfigured', message }),
  failed: (message: string = FeedbackMessages.FAILED): FeedbackSendResult => ({ kind: 'Failed', message }),
};

/** Must never block: the real one queues the write and returns at once. */
export interface FeedbackSender {
  send(payload: FeedbackPayload): Promise<FeedbackSendResult>;
}

/** For builds and tests with no Firebase. */
export const NotConfiguredFeedbackSender: FeedbackSender = {
  send: async () => FeedbackSendResults.notConfigured(),
};

/** Test double: records every payload and answers `result`. */
export class FakeFeedbackSender implements FeedbackSender {
  readonly sent: FeedbackPayload[] = [];
  constructor(public result: FeedbackSendResult = FeedbackSendResults.sent) {}
  async send(payload: FeedbackPayload): Promise<FeedbackSendResult> {
    this.sent.push(payload);
    return this.result;
  }
}

// ------------------------------------------------------------------------------------------------ status (1.0.20)

/** One of the person's own feedback docs, as far as the "Your feedback" list needs it. */
export interface MyFeedback {
  readonly id: string;
  readonly message: string;
  /** Epoch millis; null while the server time is not back yet (just sent). */
  readonly createdAt: number | null;
  /** e.g. "1.0.20"; blank counts as none. */
  readonly shippedIn: string | null;
  readonly closedReason: string | null;
}

export const myFeedback = (
  id: string,
  message: string,
  f: { createdAt?: number | null; shippedIn?: string | null; closedReason?: string | null } = {},
): MyFeedback => ({ id, message, createdAt: f.createdAt ?? null, shippedIn: f.shippedIn ?? null, closedReason: f.closedReason ?? null });

const SNIPPET_MAX = 90;
const NO_TIME = 2 ** 53;

export const MyFeedbacks = {
  SNIPPET_MAX,
  /** The chip: "Shipped in 1.0.20", "Closed" or "Received". */
  statusLabel(m: MyFeedback): string {
    const v = m.shippedIn?.trim();
    if (v) return `Shipped in ${v}`;
    const c = m.closedReason?.trim();
    if (c) return 'Closed';
    return 'Received';
  },
  /** The first line or so of the message, for the list. Dart `\s` and trim (Unicode whitespace), like the JS ones. */
  snippetOf(message: string): string {
    const flat = message.replace(/\s+/g, ' ').trim();
    if (flat.length <= SNIPPET_MAX) return flat;
    return `${flat.substring(0, SNIPPET_MAX - 1).trimEnd()}…`;
  },
  snippet: (m: MyFeedback): string => MyFeedbacks.snippetOf(m.message),
  /** From a doc's fields, read loosely: a missing or odd-typed field is treated as absent. createdAtMillis is the doc's
   * createdAt already turned into millis by the caller. */
  fromFields: (id: string, f: Readonly<Record<string, unknown>>, createdAtMillis: number | null = null): MyFeedback =>
    myFeedback(id, typeof f['message'] === 'string' ? f['message'] : '', {
      createdAt: createdAtMillis,
      shippedIn: typeof f['shippedIn'] === 'string' ? f['shippedIn'] : null,
      closedReason: typeof f['closedReason'] === 'string' ? f['closedReason'] : null,
    }),
  /** Newest first; just-sent ones (no time yet) at the top; ties by id. */
  newestFirst(items: Iterable<MyFeedback>): readonly MyFeedback[] {
    return Object.freeze(
      [...items].sort((a, b) => {
        const at = a.createdAt ?? NO_TIME;
        const bt = b.createdAt ?? NO_TIME;
        if (at !== bt) return bt < at ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      }),
    );
  },
};

/** Reads the signed-in person's own feedback. */
export interface FeedbackStatusReader {
  /** Newest first. Null = can't be read (no Firebase, offline with nothing cached, or the rules deny it): say "Status
   * isn't available yet", never an error. Must not throw. */
  mine(uid: string): Promise<readonly MyFeedback[] | null>;
}

/** No Firebase in this build: never available. */
export const NoFeedbackStatus: FeedbackStatusReader = { mine: async () => null };

export const FeedbackStatusText = {
  HEADING: 'Your feedback',
  UNAVAILABLE: "Status isn't available yet.",
  NONE: "You haven't sent any feedback yet.",
} as const;

/** Test double: answers byUid for a uid (newest first), null when denied, or throws when `throws`. */
export class FakeFeedbackStatus implements FeedbackStatusReader {
  readonly asked: string[] = [];
  byUid: Map<string, MyFeedback[]>;
  denied: boolean;
  throws: boolean;
  constructor(f: { byUid?: Map<string, MyFeedback[]>; denied?: boolean; throws?: boolean } = {}) {
    this.byUid = f.byUid ?? new Map();
    this.denied = f.denied ?? false;
    this.throws = f.throws ?? false;
  }
  async mine(uid: string): Promise<readonly MyFeedback[] | null> {
    this.asked.push(uid);
    if (this.throws) throw new Error('fake failure');
    if (this.denied) return null;
    return MyFeedbacks.newestFirst(this.byUid.get(uid) ?? []);
  }
}
