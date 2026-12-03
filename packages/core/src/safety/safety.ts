// Port of coquina_flutter lib/services/safety/safety.dart (1.0.13 store readiness: Play User Generated Content policy,
// App Store 1.2): reporting and blocking.
//
//   reports/{id}                {reporterUid, targetType, targetPath, targetOwnerUid, reason, note, excerpt, kind,
//                                createdAt, status}: create-only from the app (firestore.rules).
//   users/{uid}/blocked/{other} {name, at}: the person's own list. A blocked person's ideas and shared group recipes
//                                are hidden for them.
import type { AuthService } from '../cloud/cloudContracts';
import type { Closeable } from '../cooktogether/cookTogether';
import { kotlinTake, kotlinTrim } from '../kotlin/strings';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';

export type ReportReason = 'offensive' | 'harassment' | 'sexual' | 'dangerous' | 'spam' | 'wrong' | 'other';
export type ReportTarget = 'idea' | 'groupRecipe' | 'group' | 'aiAnswer';

export const ReportReasons = {
  label: (r: ReportReason): string =>
    ({
      offensive: 'Hateful or offensive',
      harassment: 'Bullying or harassment',
      sexual: 'Sexual content',
      dangerous: 'Violent, dangerous or illegal',
      spam: 'Spam or advertising',
      wrong: 'Wrong or unsafe answer',
      other: 'Something else',
    })[r],
  /** What a person can pick for the target (an answer from advanced features can also be just wrong). */
  forTarget: (target: ReportTarget): ReportReason[] =>
    target === 'aiAnswer' ? ['wrong', 'offensive', 'sexual', 'dangerous', 'other'] : ['offensive', 'harassment', 'sexual', 'dangerous', 'spam', 'other'],
};

export const ReportLimits = { note: 500, excerpt: 2000, path: 300 } as const;

export interface ContentReport {
  readonly target: ReportTarget;
  /** e.g. `ideas/abc`, `groups/g/recipes/r`, `ai/simplify`. */
  readonly targetPath: string;
  readonly targetOwnerUid: string | null;
  readonly reason: ReportReason;
  readonly note: string;
  /** For an advanced features answer: the start of the answer. */
  readonly excerpt: string;
  /** The advanced feature (`simplify`, `tidy`, ...), for an answer. */
  readonly kind: string;
}

export const ContentReports = {
  of: (target: ReportTarget, targetPath: string, f: Partial<Omit<ContentReport, 'target' | 'targetPath'>> = {}): ContentReport => ({
    target,
    targetPath,
    targetOwnerUid: f.targetOwnerUid ?? null,
    reason: f.reason ?? 'other',
    note: f.note ?? '',
    excerpt: f.excerpt ?? '',
    kind: f.kind ?? '',
  }),
  withReason: (r: ContentReport, reason: ReportReason, note: string): ContentReport => ({ ...r, reason, note }),
  /** The reports/{id} fields, without createdAt (the server time is added by the remote). */
  fields: (r: ContentReport, reporterUid: string): Record<string, string | null> => ({
    reporterUid,
    targetType: r.target,
    targetPath: kotlinTake(r.targetPath, ReportLimits.path),
    targetOwnerUid: r.targetOwnerUid,
    reason: r.reason,
    note: kotlinTake(kotlinTrim(r.note), ReportLimits.note),
    excerpt: kotlinTake(r.excerpt, ReportLimits.excerpt),
    kind: kotlinTake(r.kind, 20),
    status: 'new',
  }),
};

export class SafetyProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafetyProblem';
  }
}

export const SafetyText = {
  reportFailed: "Couldn't send the report just now. Check your connection, or email app.support@coquina.cooking.",
  blockFailed: "Couldn't block them just now. Try again in a moment.",
  unblockFailed: "Couldn't unblock them just now. Try again in a moment.",
  notInBuild: "This isn't available in this build.",
  signIn: 'Sign in (Settings) first.',
  notYourself: "You can't block yourself.",
  reportSent: 'Thanks. Reports are looked at within 24 hours.',
  reportTitle: 'Report this',
  reportAnswer: 'Report this answer',
  blockHelp: "You won't see their ideas or the recipes they share in your groups. They aren't told. You can unblock them in Settings > Blocked people.",
  blocked: "Blocked. You won't see their ideas or shared recipes.",
  termsTitle: 'Terms of Use',
  termsSummary:
    'Ideas and shared recipes are seen by other people, so a few rules apply. Be kind. No hateful, sexual, violent, ' +
    'bullying or illegal content, and no spam. There is zero tolerance for objectionable content or abusive ' +
    'people: reports are looked at within 24 hours, and content that breaks these rules is removed and the person ' +
    'who posted it can be blocked from Coquina.',
};

export interface SafetyRemote {
  report(uid: string, r: ContentReport): Promise<void>;
  /** uid -> the name shown when they were blocked; called at once and on every change. */
  watchBlocked(uid: string, onValue: (m: ReadonlyMap<string, string>) => void): Closeable;
  block(uid: string, other: string, name: string): Promise<void>;
  unblock(uid: string, other: string): Promise<void>;
}

/** Tests and builds without Firebase. */
export class InMemorySafetyRemote implements SafetyRemote {
  readonly reports: [string, ContentReport][] = [];
  readonly blocked = new Map<string, Map<string, string>>();
  private readonly listeners = new Set<() => void>();
  /** Set to make the next report fail (tests). */
  failReports = false;

  async report(uid: string, r: ContentReport): Promise<void> {
    if (this.failReports) throw new SafetyProblem("Couldn't send the report just now.");
    this.reports.push([uid, r]);
  }

  watchBlocked(uid: string, onValue: (m: ReadonlyMap<string, string>) => void): Closeable {
    const emit = (): void => onValue(new Map(this.blocked.get(uid) ?? []));
    emit();
    this.listeners.add(emit);
    return { close: () => this.listeners.delete(emit) };
  }

  async block(uid: string, other: string, name: string): Promise<void> {
    if (!this.blocked.has(uid)) this.blocked.set(uid, new Map());
    this.blocked.get(uid)!.set(other, name);
    for (const l of [...this.listeners]) l();
  }

  async unblock(uid: string, other: string): Promise<void> {
    this.blocked.get(uid)?.delete(other);
    for (const l of [...this.listeners]) l();
  }
}

const mapsEqual = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean =>
  a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/** The signed-in person's block list, kept current, and the actions. */
export class Safety {
  private readonly blockedFlow = new MutableStateFlow<ReadonlyMap<string, string>>(new Map(), mapsEqual);
  /** uid -> name of everyone the signed-in person blocked (empty while signed out). */
  readonly blocked: StateFlow<ReadonlyMap<string, string>> = this.blockedFlow;
  private sub: Closeable | null = null;
  private forUid: string | null | undefined = undefined;
  private readonly authSub: Closeable;

  constructor(
    private readonly auth: AuthService,
    private readonly remote: () => SafetyRemote | null,
  ) {
    this.authSub = auth.signedInUser.subscribe(() => this.follow());
    this.follow();
  }

  isBlocked(uid: string | null | undefined): boolean {
    return uid != null && this.blockedFlow.value.has(uid);
  }

  private follow(): void {
    const uid = this.auth.signedInUser.value?.uid ?? null;
    if (uid === this.forUid && (this.sub !== null || uid === null)) return;
    this.forUid = uid;
    this.sub?.close();
    this.sub = null;
    this.blockedFlow.value = new Map();
    const r = uid === null ? null : this.remote();
    if (r === null || uid === null) return;
    try {
      this.sub = r.watchBlocked(uid, (m) => {
        if (this.forUid === uid) this.blockedFlow.value = new Map(m);
      });
    } catch {
      this.sub = null;
    }
  }

  private need(): SafetyRemote {
    const r = this.remote();
    if (r === null) throw new SafetyProblem(SafetyText.notInBuild);
    return r;
  }

  private uid(): string {
    const u = this.auth.signedInUser.value?.uid;
    if (u === undefined) throw new SafetyProblem(SafetyText.signIn);
    return u;
  }

  async report(r: ContentReport): Promise<void> {
    return this.need().report(this.uid(), r);
  }

  async block(other: string, name: string): Promise<void> {
    const me = this.uid();
    if (other === me) throw new SafetyProblem(SafetyText.notYourself);
    await this.need().block(me, other, name);
    // Hidden at once, before the listener catches up.
    this.blockedFlow.value = new Map([...this.blockedFlow.value, [other, name]]);
  }

  async unblock(other: string): Promise<void> {
    await this.need().unblock(this.uid(), other);
    const next = new Map(this.blockedFlow.value);
    next.delete(other);
    this.blockedFlow.value = next;
  }

  dispose(): void {
    this.authSub.close();
    this.sub?.close();
    this.sub = null;
  }
}
