// The brand in shopping searches (Todd 2026-12-01: "use it in shopping searches"). Its own file so the search modules
// (meijerSearch, stepShop, krogerApi) need nothing else from the pantry.
import { kotlinLowercase } from '../kotlin/strings';

/**
 * The words a store's search gets for an item: "brand product" when a brand is set ("lawry's seasoned salt"), the
 * product alone otherwise. The brand is left off when the product words already hold it (an older item named
 * "Lawry's Seasoned Salt"). No second search without the brand: none of the searches had a fallback before.
 */
export function brandedQuery(brand: string | null, product: string): string {
  const b = (brand ?? '').replace(/\s+/g, ' ').trim();
  const q = product.replace(/\s+/g, ' ').trim();
  if (b === '') return q;
  const lb = kotlinLowercase(b);
  if (kotlinLowercase(q).includes(lb)) return q;
  return q === '' ? lb : `${lb} ${q}`;
}
