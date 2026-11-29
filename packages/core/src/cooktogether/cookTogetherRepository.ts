// Port of coquina_flutter lib/services/cooktogether/cook_together_repository.dart (Kotlin CookTogetherRepository.kt):
// the group's host (its owner) starts a session from a recipe in their box; cooks join and their step goes to
// progress/{uid} through a debounced ProgressWriter; the host watches progress. Listeners only, no server code.
//
// Dart's Streams are callback observers here: each `observe...` attaches the remote listener and returns its handle.
import type { AuthService } from '../cloud/cloudContracts';
import type { RecipeRepository } from '../data/repositories';
import { Groups } from '../groups/groups';
import type { GroupsRepository } from '../groups/groupsRepository';
import { kotlinLowercase, kotlinTake } from '../kotlin/strings';
import { copyRecipe, type Recipe } from '../model/models';
import {
  CookSessions,
  CookTogetherException,
  CookTogetherIds,
  CookTogetherLimits,
  newestOpen,
  SessionRecipes,
  type Closeable,
  type CookProgress,
  type CookSession,
  type CookTogetherRemote,
} from './cookTogether';
import { ProgressWriter } from './progressWriter';

export type CookTogetherResult = { readonly kind: 'Ok'; readonly sessionId: string | null } | { readonly kind: 'Failed'; readonly message: string };
/** "Save to my recipes": saved now, or this session's copy was already in the box (nothing duplicated). */
export type SaveOutcome = { readonly kind: 'Saved' | 'AlreadySaved'; readonly recipeId: string };

const NONE: Closeable = { close: () => {} };
const failed = (message: string): CookTogetherResult => ({ kind: 'Failed', message });

export class CookTogetherRepository {
  static readonly openCheckMs = 3000;
  static readonly signIn = 'Sign in (Settings) to cook together.';
  static readonly hostOnly = "Only the group's host can start Cook Together.";
  static readonly alreadyRunning = 'A Cook Together session is already running in this group.';
  static readonly generic = 'Something went wrong. Try again in a minute.';

  constructor(
    private readonly auth: AuthService,
    private readonly remote: () => CookTogetherRemote | null,
    private readonly groups: GroupsRepository,
    private readonly recipes: RecipeRepository,
    private readonly clock: () => number,
  ) {}

  get uid(): string | null {
    return this.auth.signedInUser.value?.uid ?? null;
  }

  /** The newest session still marked open in the group (callers also check CookSessions.isOpen with a clock). */
  observeOpenSession(groupId: string, onValue: (s: CookSession | null) => void): Closeable {
    const r = this.remote();
    if (r === null) {
      onValue(null);
      return NONE;
    }
    try {
      return r.listenOpenSessions(
        groupId,
        (list) => {
          let newest: CookSession | null = null;
          for (const s of list) if (newest === null || s.startedAt > newest.startedAt) newest = s;
          onValue(newestOpen(list, this.clock()) ?? newest);
        },
        () => onValue(null),
      );
    } catch {
      return NONE;
    }
  }

  observeSession(groupId: string, sessionId: string, onValue: (s: CookSession | null) => void): Closeable {
    const r = this.remote();
    if (r === null) {
      onValue(null);
      return NONE;
    }
    try {
      return r.listenSession(groupId, sessionId, onValue, () => onValue(null));
    } catch {
      return NONE;
    }
  }

  /** Every cook's progress, by name (host only; the rules refuse anyone else, which reads as an empty list). */
  observeProgress(groupId: string, sessionId: string, onValue: (p: CookProgress[]) => void): Closeable {
    const r = this.remote();
    if (r === null) {
      onValue([]);
      return NONE;
    }
    try {
      return r.listenProgress(
        groupId,
        sessionId,
        (it) => onValue([...it].sort((a, b) => { const x = kotlinLowercase(a.name); const y = kotlinLowercase(b.name); return x < y ? -1 : x > y ? 1 : 0; })),
        () => onValue([]),
      );
    } catch {
      return NONE;
    }
  }

  /** The first answer of observeOpenSession, or null after openCheckMs. */
  private firstOpenSession(groupId: string): Promise<CookSession | null> {
    return new Promise((resolve) => {
      let done = false;
      let handle: Closeable = NONE;
      const finish = (s: CookSession | null): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        queueMicrotask(() => handle.close());
        resolve(s);
      };
      const timer = setTimeout(() => finish(null), CookTogetherRepository.openCheckMs);
      handle = this.observeOpenSession(groupId, finish);
      if (done) handle.close();
    });
  }

  /** Host only: starts a session from the recipe. One open session per group (an app rule). */
  async start(groupId: string, recipe: Recipe): Promise<CookTogetherResult> {
    const user = this.auth.signedInUser.value;
    if (user === null) return failed(CookTogetherRepository.signIn);
    const r = this.remote();
    if (r === null) return failed(CookTogetherRepository.signIn);
    const group = this.groups.group(groupId);
    if (group === null) return failed('That group is gone.');
    if (!Groups.isOwner(group, user.uid)) return failed(CookTogetherRepository.hostOnly);
    const snapshot = SessionRecipes.from(recipe);
    if (snapshot.steps.length === 0) return failed('That recipe has no steps to cook from.');
    const running = await this.firstOpenSession(groupId);
    if (running !== null && CookSessions.isOpen(running, this.clock())) return failed(CookTogetherRepository.alreadyRunning);
    const name = Groups.member(group, user.uid)?.name ?? user.displayName ?? 'Host';
    try {
      const id = await r.startSession(
        groupId,
        kotlinTake(recipe.id, CookTogetherLimits.recipeIdMax),
        snapshot,
        user.uid,
        kotlinTake(name, CookTogetherLimits.nameMax),
        this.clock() + CookTogetherLimits.sessionMillis,
      );
      return { kind: 'Ok', sessionId: id };
    } catch (e) {
      return failed(e instanceof CookTogetherException ? e.message : CookTogetherRepository.generic);
    }
  }

  async end(groupId: string, sessionId: string): Promise<CookTogetherResult> {
    const r = this.remote();
    if (r === null) return failed(CookTogetherRepository.signIn);
    try {
      await r.endSession(groupId, sessionId);
      return { kind: 'Ok', sessionId };
    } catch (e) {
      return failed(e instanceof CookTogetherException ? e.message : CookTogetherRepository.generic);
    }
  }

  /** The signed-in cook's debounced progress writes for one session; null when signed out. */
  progressWriter(groupId: string, sessionId: string): ProgressWriter | null {
    const user = this.auth.signedInUser.value;
    if (user === null) return null;
    const r = this.remote();
    if (r === null) return null;
    const g = this.groups.group(groupId);
    const name = (g === null ? null : Groups.member(g, user.uid)?.name) ?? user.displayName ?? 'Cook';
    return new ProgressWriter(name, (update) => r.writeProgress(groupId, sessionId, user.uid, update));
  }

  /** The session's recipe as it is saved in a cook's own box (one id per session). */
  recipeFor(session: CookSession): Recipe {
    return SessionRecipes.toRecipe(session.recipe, CookTogetherIds.savedRecipeId(session.groupId, session.id));
  }

  isSaved(session: CookSession): boolean {
    return this.recipes.get(CookTogetherIds.savedRecipeId(session.groupId, session.id)) !== null;
  }

  /** Copies the session's recipe into my box, once: a second tap finds the copy and saves nothing. */
  saveToMyRecipes(session: CookSession): SaveOutcome {
    const id = CookTogetherIds.savedRecipeId(session.groupId, session.id);
    if (this.recipes.get(id) !== null) return { kind: 'AlreadySaved', recipeId: id };
    const stored = this.recipes.save(copyRecipe(SessionRecipes.toRecipe(session.recipe, id), { sourceName: `Cook Together with ${session.hostName}` }));
    return { kind: 'Saved', recipeId: stored.id };
  }
}
