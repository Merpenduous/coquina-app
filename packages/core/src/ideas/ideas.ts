// Port of coquina_flutter lib/services/ideas/ideas.dart (Todd's change 1.0.10, votes up and down 1.0.22, moderation
// 2026-11-27): the ideas board. Signed-in people post an idea (short title, optional detail) and vote others up or
// down, one vote each. Only ideas posted here show: the private feedback/* entries never do. Todd can hide an idea, set
// its status and approve or reject one waiting for review. Firestore: ideas/{id}, ideas/{id}/votes/{uid}, ideaPosts/{uid}
// (rate limit). The Firestore side is the app's (apps/mobile services/ideasRemote.ts); this is the shape and the rules.
import { ContentFilter } from '../safety/contentFilter';

export type IdeaStatus = 'new' | 'considering' | 'planned' | 'shipped' | 'notPlanned';
export const IDEA_STATUSES: readonly IdeaStatus[] = ['new', 'considering', 'planned', 'shipped', 'notPlanned'];
export const IDEA_STATUS_LABELS: Readonly<Record<IdeaStatus, string>> = {
  new: 'New',
  considering: 'Under consideration',
  planned: 'Planned',
  shipped: 'Shipped',
  notPlanned: 'Not planned',
};
export const ideaStatusOf = (w: unknown): IdeaStatus => (IDEA_STATUSES as readonly unknown[]).includes(w) ? (w as IdeaStatus) : 'new';

export interface Idea {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly uid: string;
  /** The name shown with the idea: the poster's first name, or IDEA_NO_NAME. Never any part of an email address
   * (fromFields replaces a stored email-derived label). */
  readonly firstName: string;
  /** Epoch ms (0 while the server time is still on its way). */
  readonly createdAt: number;
  readonly up: number;
  readonly down: number;
  readonly status: IdeaStatus;
  readonly hidden: boolean;
  /** Posted by an app up to 1.0.21 (no up / down / score yet): its first new vote writes the counts out in full. */
  readonly oldShape: boolean;
  /** '' (not moderated), 'pending', 'needs_human', 'approved' or 'rejected' (written by the server and Todd only). */
  readonly moderation: string;
}

export const idea = (id: string, title: string, uid: string, firstName: string, createdAt: number, f: Partial<Omit<Idea, 'id' | 'title' | 'uid' | 'firstName' | 'createdAt'>> = {}): Idea => ({
  id,
  title,
  detail: f.detail ?? '',
  uid,
  firstName,
  createdAt,
  up: f.up ?? 0,
  down: f.down ?? 0,
  status: f.status ?? 'new',
  hidden: f.hidden ?? false,
  oldShape: f.oldShape ?? false,
  moderation: f.moderation ?? '',
});

export const Ideas = {
  score: (i: Idea): number => i.up - i.down,
  /** Waiting for (or held for) a check: shown to its author as "Waiting for review" and to Todd in Review ideas. */
  awaitingReview: (i: Idea): boolean => i.moderation === 'pending' || i.moderation === 'needs_human',
  rejected: (i: Idea): boolean => i.moderation === 'rejected',
  /** The counts after a person's vote goes from -> to (1, -1 or 0 = none). */
  withVote(i: Idea, from: number, to: number): Idea {
    const [du, dd] = IdeaVote.delta(from, to);
    return { ...i, up: i.up + du, down: i.down + dd, oldShape: false };
  },
  /** An idea doc's fields (createdAt already as epoch ms or null), old shape included. */
  fromFields(id: string, m: Readonly<Record<string, unknown>>, createdAtMs: number | null): Idea {
    // An idea without `score` is the old shape: up = votes, down = 0.
    const old = !('score' in m);
    const count = (k: string): number => (typeof m[k] === 'number' ? Math.trunc(m[k] as number) : 0);
    const s = (k: string, d: string): string => (typeof m[k] === 'string' ? (m[k] as string) : d);
    return {
      id,
      title: s('title', ''),
      detail: s('detail', ''),
      uid: s('uid', ''),
      firstName: IdeaLimits.shownName(m['firstName']),
      createdAt: createdAtMs ?? 0,
      up: old ? count('votes') : count('up'),
      down: old ? 0 : count('down'),
      status: ideaStatusOf(m['status']),
      hidden: m['hidden'] === true,
      oldShape: old,
      moderation: s('moderation', ''),
    };
  },
};

/** One vote per person: up (+1), down (-1) or none (0). */
export const IdeaVote = {
  up: 1,
  down: -1,
  none: 0,
  /** The same arrow again clears it, the other arrow switches it. */
  next: (current: number, tapped: number): number => (current === tapped ? 0 : tapped),
  /** How the up and down counts move when a vote goes from -> to. */
  delta: (from: number, to: number): [number, number] => [(to === 1 ? 1 : 0) - (from === 1 ? 1 : 0), (to === -1 ? 1 : 0) - (from === -1 ? 1 : 0)],
  /** A stored vote value: 1 or -1; an old {at} vote doc (no value) counts as up. */
  of(value: unknown): number {
    if (value === null || value === undefined) return 1;
    if (typeof value === 'number') {
      const v = Math.trunc(value);
      if (v === -1) return -1;
      if (v === 1) return 1;
    }
    return 0;
  },
};

/** Shown for a poster with no name on their sign-in, and for an idea stored with an email-derived label. */
export const IDEA_NO_NAME = 'A Coquina cook';

/** Under the app's Share an idea box: who sees an idea, and with what name. */
export const IDEA_NAME_NOTE = `Everyone signed in sees it, with your first name from your Google or Apple sign-in (or "${IDEA_NO_NAME}" if it has no name).`;

/** The retired email-derived label: two characters, "...", two characters (counted as code points). */
const EMAIL_DERIVED = /^.{2}\.\.\..{2}$/su;

export const IdeaLimits = {
  titleMin: 3,
  titleMax: 80,
  detailMax: 500,
  nameMax: 30,
  betweenMs: 60_000,

  /** Why title/detail can't be posted, or null. */
  problem(title: string, detail: string): string | null {
    const t = title.trim();
    if (t.length < IdeaLimits.titleMin) return `Give it a short title (at least ${IdeaLimits.titleMin} letters).`;
    if (t.length > IdeaLimits.titleMax) return `Keep the title under ${IdeaLimits.titleMax} characters.`;
    if (detail.trim().length > IdeaLimits.detailMax) return `Keep the details under ${IdeaLimits.detailMax} characters.`;
    // 1.0.13 (UGC): everyone signed in sees it.
    if (ContentFilter.flags(t) || ContentFilter.flags(detail)) return ContentFilter.message;
    return null;
  },

  /** The name a new idea is posted with (2026-12-04, as the privacy policy says): the first word of the account's
   * display name from its Google or Apple sign-in ("Sam Example" -> "Sam"). No name -> IDEA_NO_NAME. Never anything
   * from an email address: a name with an @ in it is treated as no name. */
  firstName(displayName: string | null | undefined): string {
    const n = (displayName ?? '').trim().split(/\s+/)[0] ?? '';
    if (n === '' || n.includes('@')) return IDEA_NO_NAME;
    return n.length > IdeaLimits.nameMax ? n.substring(0, IdeaLimits.nameMax) : n;
  },

  /** The name an idea shows, from its stored firstName, at display time. Ideas posted between 2026-11-30 and
   * 2026-12-04 (and by app builds of that time) stored a label made from the email address: its first two and last
   * two characters ("ab...yz") or "Anon". Those, anything with an @, and a missing or blank name all show as
   * IDEA_NO_NAME, so no part of an email address is ever shown on the board. */
  shownName(stored: unknown): string {
    const n = typeof stored === 'string' ? stored.trim() : '';
    if (n === '' || n.includes('@') || n === 'Anon' || EMAIL_DERIVED.test(n)) return IDEA_NO_NAME;
    return n;
  },

  /** Highest score first (then newest); or newest first. */
  sorted(ideas: Iterable<Idea>, newest: boolean): Idea[] {
    return [...ideas].sort((a, b) => {
      if (!newest) {
        const v = Ideas.score(b) - Ideas.score(a);
        if (v !== 0) return v;
      }
      return b.createdAt - a.createdAt;
    });
  },

  /** Feedback text as an idea: the first line is the title (cut at a word), the rest the detail. */
  fromText(text: string): [string, string] {
    const all = text.trim();
    const nl = all.indexOf('\n');
    let title = (nl < 0 ? all : all.substring(0, nl)).trim();
    let rest = nl < 0 ? '' : all.substring(nl + 1).trim();
    if (title.length > IdeaLimits.titleMax) {
      let cut = title.lastIndexOf(' ', IdeaLimits.titleMax - 1);
      if (cut < IdeaLimits.titleMin) cut = IdeaLimits.titleMax - 1;
      const more = title.substring(cut).trim();
      title = `${title.substring(0, cut).trim()}…`;
      rest = rest === '' ? `…${more}` : `…${more}\n${rest}`;
    }
    if (rest.length > IdeaLimits.detailMax) rest = `${rest.substring(0, IdeaLimits.detailMax - 1).trim()}…`;
    return [title, rest];
  },
};

/** Todd decides on the board (his verified Google account; the rules check the same). */
export const isIdeaAdmin = (email: string | null | undefined): boolean => email === 'todd@bluegrass.digital';

/** What the author sees under their own idea while it waits. */
export const IDEA_WAITING_FOR_REVIEW = 'Waiting for review (usually within a day)';

/** Something the board can say no to. */
export class IdeaProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdeaProblem';
  }
}

export interface IdeasRemote {
  /** The ideas (all = hidden ones too: Todd only). Returns the stop function. */
  watch(all: boolean, onValue: (ideas: Idea[]) => void, onError: () => void): () => void;
  /** Of ids, uid's vote on each one voted on (1 up, -1 down); the rest have none. */
  myVotes(uid: string, ids: readonly string[]): Promise<Map<string, number>>;
  post(uid: string, firstName: string, title: string, detail: string): Promise<void>;
  /** uid's vote on idea goes from -> to; the idea's counts move with it. */
  vote(uid: string, idea: Idea, from: number, to: number): Promise<void>;
  setStatus(ideaId: string, status: IdeaStatus): Promise<void>;
  setHidden(ideaId: string, hidden: boolean): Promise<void>;
  /** uid's own ideas, hidden ones too (waiting for review). Refused before the moderation rules: then empty. */
  watchMine(uid: string, onValue: (ideas: Idea[]) => void): () => void;
  /** Todd's Approve / Reject: the moderation fields and hidden, nothing else. */
  moderate(ideaId: string, approve: boolean): Promise<void>;
}

/** Tests and phones without Firebase: the same rules, in memory. */
export class InMemoryIdeasRemote implements IdeasRemote {
  readonly ideas = new Map<string, Idea>();
  /** idea id -> uid -> 1 (up) or -1 (down). */
  readonly votes = new Map<string, Map<string, number>>();
  readonly lastPost = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private next = 0;
  constructor(private readonly now: () => number = () => Date.now()) {}

  private tell(): void {
    for (const f of [...this.listeners]) f();
  }
  private follow(f: () => void): () => void {
    this.listeners.add(f);
    f();
    return () => this.listeners.delete(f);
  }

  watch(all: boolean, onValue: (ideas: Idea[]) => void): () => void {
    return this.follow(() => onValue([...this.ideas.values()].filter((i) => all || !i.hidden)));
  }

  async myVotes(uid: string, ids: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const id of ids) {
      const v = this.votes.get(id)?.get(uid);
      if (v !== undefined) out.set(id, v);
    }
    return out;
  }

  async post(uid: string, firstName: string, title: string, detail: string): Promise<void> {
    const t = this.now();
    const last = this.lastPost.get(uid);
    if (last !== undefined && t - last < IdeaLimits.betweenMs) throw new IdeaProblem('One idea a minute, please. Try again shortly.');
    const p = IdeaLimits.problem(title, detail);
    if (p !== null) throw new IdeaProblem(p);
    this.lastPost.set(uid, t);
    const id = `idea${this.next++}`;
    this.ideas.set(id, idea(id, title.trim(), uid, firstName, t, { detail: detail.trim() }));
    this.tell();
  }

  async vote(uid: string, i: Idea, from: number, to: number): Promise<void> {
    // The rules' checks: the idea is there and visible, from is the vote on record, and the vote changes.
    const it = this.ideas.get(i.id);
    if (!this.votes.has(i.id)) this.votes.set(i.id, new Map());
    const v = this.votes.get(i.id)!;
    if (it === undefined || it.hidden || from === to || (v.get(uid) ?? 0) !== from || ![1, 0, -1].includes(to)) throw new IdeaProblem("Couldn't count that vote just now.");
    if (to === 0) v.delete(uid);
    else v.set(uid, to);
    this.ideas.set(i.id, Ideas.withVote(it, from, to));
    this.tell();
  }

  async setStatus(ideaId: string, status: IdeaStatus): Promise<void> {
    this.ideas.set(ideaId, { ...this.ideas.get(ideaId)!, status });
    this.tell();
  }

  async setHidden(ideaId: string, hidden: boolean): Promise<void> {
    this.ideas.set(ideaId, { ...this.ideas.get(ideaId)!, hidden });
    this.tell();
  }

  watchMine(uid: string, onValue: (ideas: Idea[]) => void): () => void {
    return this.follow(() => onValue([...this.ideas.values()].filter((i) => i.uid === uid)));
  }

  async moderate(ideaId: string, approve: boolean): Promise<void> {
    this.ideas.set(ideaId, { ...this.ideas.get(ideaId)!, moderation: approve ? 'approved' : 'rejected', hidden: !approve });
    this.tell();
  }
}
