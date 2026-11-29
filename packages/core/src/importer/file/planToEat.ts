// Port of coquina_flutter lib/importer/file/plan_to_eat.dart (Kotlin PlanToEat.kt): a bounded CSV reader and Plan to
// Eat's CSV export.
import { KotlinChar, kotlinIsBlank, kotlinLines, kotlinLowercase, kotlinTrim, removePrefix } from '../../kotlin/strings';
import { ImportRefused } from './importSafety';
import { StringReader, useStream, type Reader } from './javaIo';
import { RecipeBuilder, type Sink } from './recipeBuilder';
import type { TextSource } from './safeText';

const MAX_RECORD = 1000000;

/** Quoted, multi-line CSV with every size bounded. A quote that never closes fails the file instead of swallowing it. */
export class CsvReader {
  private readonly delimiter: number;
  private readonly buf = new Uint16Array(8192);
  private pos = 0;
  private end = 0;
  constructor(
    private readonly reader: Reader,
    delimiter: string,
    private readonly maxCell: number,
  ) {
    this.delimiter = delimiter.charCodeAt(0);
  }
  private peek(): number {
    if (this.pos >= this.end) {
      const r = this.reader.read(this.buf, 0, this.buf.length);
      this.end = r < 0 ? 0 : r;
      this.pos = 0;
      if (this.end === 0) return -1;
    }
    return this.buf[this.pos]!;
  }
  private next(): number {
    const c = this.peek();
    if (c >= 0) this.pos++;
    return c;
  }

  /** The next record, or null at the end. */
  record(): string[] | null {
    if (this.peek() < 0) return null;
    const out: string[] = [];
    let sb: number[] = [];
    let blank = true;
    let quoted = false;
    let total = 0;
    const cell = (): string => {
      let s = '';
      for (let i = 0; i < sb.length; i += 4096) s += String.fromCharCode(...sb.slice(i, i + 4096));
      return s;
    };
    const append = (c: number): void => {
      sb.push(c);
      if (blank && !KotlinChar.isWhitespace(c)) blank = false;
    };
    const reset = (): void => {
      sb = [];
      blank = true;
    };
    for (;;) {
      const c = this.next();
      if (c < 0) {
        if (quoted) throw new ImportRefused('DAMAGED', 'unclosed quote');
        out.push(cell());
        return out;
      }
      if (++total > MAX_RECORD) {
        if (quoted) throw new ImportRefused('DAMAGED', 'unclosed quote');
        throw new ImportRefused('LIMIT', 'row size');
      }
      if (quoted) {
        if (c === 0x22) {
          if (this.peek() === 0x22) {
            this.next();
            if (sb.length < this.maxCell) append(0x22);
          } else quoted = false;
        } else if (sb.length < this.maxCell) append(c);
        continue;
      }
      if (c === 0x22 && blank) {
        reset();
        quoted = true;
      } else if (c === this.delimiter) {
        out.push(cell());
        reset();
        if (out.length > 300) throw new ImportRefused('LIMIT', 'columns');
      } else if (c === 0x0a || c === 0x0d) {
        if (c === 0x0d && this.peek() === 0x0a) this.next();
        out.push(cell());
        return out;
      } else if (sb.length < this.maxCell) append(c);
    }
  }
}

const MUST = ['title', 'ingredients', 'directions'];
const ONE_OF = new Set(['main ingredient', 'url host', 'public url', 'photo url']);
const NUTRITION = ['calories', 'fat', 'saturated fat', 'cholesterol', 'sodium', 'sugar', 'carbohydrate', 'fiber', 'protein'];

export const PlanToEat = {
  /** The delimiter when head starts with a Plan to Eat header, else null. */
  delimiter(head: string): string | null {
    for (const d of [',', ';', '\t']) {
      let first: string[] | null;
      try {
        first = new CsvReader(new StringReader(head), d, 200).record();
      } catch (e) {
        if (!(e instanceof ImportRefused)) throw e;
        first = null;
      }
      const cells = new Set((first ?? []).map((it) => kotlinLowercase(kotlinTrim(it))));
      // Lower-case headers belong to other apps' files.
      if (MUST.every((m) => cells.has(m)) && [...cells].filter((c) => ONE_OF.has(c)).length >= 2 && first!.some((it) => kotlinTrim(it) === 'Title')) return d;
    }
    return null;
  },

  read(src: TextSource, sink: Sink): boolean {
    const delimiter = PlanToEat.delimiter(src.head());
    if (delimiter === null) return false;
    useStream(src.reader(), (r) => {
      const csv = new CsvReader(r, delimiter, sink.ctx.limits.maxFieldChars);
      const header = (csv.record() ?? []).map((it) => kotlinLowercase(kotlinTrim(it)));
      for (;;) {
        sink.ctx.budget.check();
        const row = csv.record();
        if (row === null) break;
        if (row.every((it) => kotlinIsBlank(it))) continue;
        const label = sink.nextLabel();
        const cell = (name: string): string | null => {
          const at = header.indexOf(name);
          if (at < 0 || at >= row.length) return null;
          const v = row[at]!;
          return !kotlinIsBlank(v) ? v : null;
        };
        sink.guard(
          () => cell('title') ?? label,
          () => {
            const b = new RecipeBuilder(sink.ctx, 'PLAN_TO_EAT', label);
            b.titleOf(cell('title'));
            b.descriptionOf(cell('description'));
            // A blank amount leaves a leading ", " on the line.
            const ing = cell('ingredients');
            b.ingredientBlock(
              ing === null
                ? null
                : kotlinLines(ing)
                    .map((it) => kotlinTrim(removePrefix(kotlinTrim(it), ',')))
                    .join('\n'),
              'colon',
            );
            b.stepBlock(cell('directions'), 'colon');
            b.servings(cell('servings'));
            b.yields(cell('yield'));
            b.time('prep', cell('prep time'));
            b.time('cook', cell('cook time'));
            b.time('total', cell('total time'));
            for (const it of ['course', 'cuisine', 'main ingredient', 'tags']) b.tagList(cell(it));
            b.rating(cell('rating'));
            b.source(cell('source'));
            b.sourceUrl(cell('url'));
            b.image(cell('photo url'));
            const nutrition: string[] = [];
            for (const n of NUTRITION) {
              const c = cell(n);
              if (c === null) continue;
              const v = kotlinTrim(c);
              if (v !== '0' && v.length < 40) nutrition.push(`${n} ${v}`);
            }
            if (nutrition.length > 0) b.fact('Nutrition', nutrition.join(' · '));
            sink.add(b.build());
          },
        );
      }
    });
    return true;
  },
};
