// Shopping mode (2026-12-03): a line new on a shared list carries `addedBy` (the adder's uid). Until the server's rules
// take that field (firestore.rules groceryOk, its own website PR), a write that sets it is refused as a whole. So the
// list never stops syncing in between: a grocery push refused while it carries addedBy is sent again without it (the
// line then shows as "Someone added" on the others' phones). Each push tries with it first, so nothing has to be
// switched on once the rules are live. Used by the phone (services/cloud.ts); the website does the same in pushFields.
import type { StampedDoc } from './fieldMerge';
import type { SyncRemote } from './syncSupport';

export const ADDED_BY_FIELD = 'addedBy';

/** users/{uid}/grocery or families/{fid}/grocery. */
const isGroceryPath = (collectionPath: string): boolean => /^(users|families)\/[^/]+\/grocery$/.test(collectionPath);

/** [doc] without addedBy (null when it has none). */
export function withoutAddedBy(doc: StampedDoc): StampedDoc | null {
  if (!doc.fields.has(ADDED_BY_FIELD)) return null;
  const fields = new Map(doc.fields);
  const ts = new Map(doc.ts);
  fields.delete(ADDED_BY_FIELD);
  ts.delete(ADDED_BY_FIELD);
  return { fields, ts };
}

/** [remote] whose grocery pushes fall back to no addedBy when the server refuses the field. */
export function addedByFallback(remote: SyncRemote): SyncRemote {
  return {
    fetch: (path) => remote.fetch(path),
    fetchFromServer: (path) => remote.fetchFromServer(path),
    listen: (path, o) => remote.listen(path, o),
    isTransient: (e) => remote.isTransient(e),
    isPermissionDenied: (e) => remote.isPermissionDenied(e),
    isNonTransient: (e) => remote.isNonTransient(e),
    push: async (collectionPath, docId, local, hooks) => {
      try {
        return await remote.push(collectionPath, docId, local, hooks);
      } catch (e) {
        const bare = isGroceryPath(collectionPath) && remote.isPermissionDenied(e) ? withoutAddedBy(local) : null;
        if (bare === null || bare.fields.size === 0) throw e;
        return remote.push(collectionPath, docId, bare, hooks);
      }
    },
  };
}
