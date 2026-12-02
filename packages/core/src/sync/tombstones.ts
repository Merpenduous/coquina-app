// Deletes keep no content (privacy review PR-1, 2026-12-02; the privacy policy: "Deleted data is removed within 30
// days"). A delete has always been a tombstone, `isDeleted: true` with its own stamp, merged like any other field; until
// now the rest of the document stayed on the server, so a deleted recipe kept its title, ingredients, steps and notes
// for ever. Now, whenever a push leaves a document deleted, the push clears every content field in the same
// transaction. The website (coquina web/src/model.js tombstoneWrite) and the server's nightly cleanup and backfill
// (coquina firebase/functions/lib/tombstones.js) write the same shape.
//
// THE TOMBSTONE SHAPE: isDeleted true, `_ts` (every field's stamp), `_m`, and every other field null, stamped with the
// delete's own stamp, except
//   - fields an installed build needs to read the document at all get an empty value instead (recipes.title,
//     pantry.name, plan.title, grocery.key and grocery.name): with null, a phone could not decode the merged row and
//     would never apply the delete (applyInTransaction's normalize);
//   - plan.epochDay and plan.kind stay (required by the decoder, and not content);
//   - recipes.photoRef stays until the server purges the tombstone: the photo sweep (photo/photoUpload.ts) reads it from
//     the deleted row to remove the backed-up photo.
// Why it is safe for the merge: the clear is applied ONLY when the merged result is deleted, i.e. when no field is newer
// than the delete (FieldMerge's revive rule), and every cleared field is stamped AT the delete, so the clear never
// revives anything and an older copy of a field (an offline phone's edit made before the delete) loses to it. An edit
// newer than the delete still revives the document, as before; the phone that revives it sends its whole row along
// (FirestoreSyncService: reviveWhole), so the content comes back from the one place that still has it.
import { kx, type JsonElement } from '../kotlin/jsonElement';
import { FieldMerge, StampedDocs, type StampedDoc } from './fieldMerge';

export interface TombstoneSpec {
  /** Fields kept as they are. */
  readonly keep: readonly string[];
  /** Fields that must stay readable: cleared to this value instead of null. */
  readonly blank: Readonly<Record<string, JsonElement>>;
}

/** Per collection (the last path segment). The server's SPECS and the website's TOMBSTONE_SPECS are the same lists. */
export const TOMBSTONE_SPECS: Readonly<Record<'recipes' | 'pantry' | 'plan' | 'grocery', TombstoneSpec>> = {
  recipes: { keep: ['photoRef'], blank: { title: kx.str('') } },
  pantry: { keep: [], blank: { name: kx.str('') } },
  plan: { keep: ['epochDay', 'kind'], blank: { title: kx.str('') } },
  grocery: { keep: [], blank: { key: kx.str(''), name: kx.str('') } },
};

const PERSONAL = /^users\/[^/]+\/(recipes|pantry|plan|grocery)$/;
const FAMILY = /^families\/[^/]+\/(plan|grocery|pantry)$/;

export const Tombstones = {
  /** The spec for a collection whose deletes clear content (the per-person sync collections, the family plan, list and
   * pantry), or null (group recipes: the group owner's takedown may only write isDeleted, so the server clears those). */
  specFor(collectionPath: string): TombstoneSpec | null {
    const m = PERSONAL.exec(collectionPath) ?? FAMILY.exec(collectionPath);
    return m === null ? null : TOMBSTONE_SPECS[m[1] as keyof typeof TOMBSTONE_SPECS];
  },

  /** doc with its content cleared when it is deleted (see the top of this file); any other doc as it is. */
  scrub(doc: StampedDoc, spec: TombstoneSpec): StampedDoc {
    if (!StampedDocs.isDeleted(doc)) return doc;
    const at = StampedDocs.tsOf(doc, FieldMerge.deleted);
    for (const [k, t] of doc.ts) if (k !== FieldMerge.deleted && doc.fields.has(k) && t > at) return doc; // alive (never after a merge)
    const fields = new Map(doc.fields);
    const ts = new Map(doc.ts);
    for (const k of doc.fields.keys()) {
      if (k === FieldMerge.deleted || spec.keep.includes(k)) continue;
      fields.set(k, spec.blank[k] ?? kx.NULL);
      ts.set(k, at);
    }
    return { fields, ts };
  },

  /** What a push to collectionPath stores: the merge of the server copy and the local change, cleared when it ends
   * deleted, and the part of it the server does not have yet (empty = nothing to write). */
  forPush(collectionPath: string, remote: StampedDoc, local: StampedDoc): { merged: StampedDoc; write: StampedDoc } {
    const spec = Tombstones.specFor(collectionPath);
    const m = FieldMerge.merge(remote, local);
    const merged = spec === null ? m : Tombstones.scrub(m, spec);
    return { merged, write: FieldMerge.changes(remote, merged) };
  },
};
