// kotlin.random.Random (port of the kotlin.random section of coquina_flutter lib/domain/kotlin_compat.dart):
// `KotlinRandom.of(seed)` is Kotlin `Random(seed: Int)`, a port of the stdlib's XorWowRandom (Marsaglia xorwow, the 64
// discarded warm-up values, and nextInt(from, until) / nextDouble / nextLong / nextBoolean built on nextBits), so a
// seeded run draws the same numbers as Kotlin. All state is Int32 (`| 0`), shifts are Kotlin's `ushr` (`>>>`).

export abstract class KotlinRandom {
  /** `nextBits(bitCount)`: bitCount (0..32) random bits as a non-negative Int (signed when bitCount is 32). */
  abstract nextBits(bitCount: number): number;

  protected nextInt32(): number {
    return this.nextBits(32);
  }

  /** Kotlin `Random(seed: Int)`. */
  static of(seed: number): KotlinRandom {
    const s = seed | 0;
    return XorWowRandom.seeded(s, s >> 31);
  }

  /** Kotlin `Random(seed: Long)`. */
  static ofLong(seed: bigint): KotlinRandom {
    return XorWowRandom.seeded(Number(BigInt.asIntN(32, seed)), Number(BigInt.asIntN(32, seed >> 32n)));
  }

  /** Kotlin `Random.Default` (not reproducible, like Kotlin's). */
  static readonly defaultRandom: KotlinRandom = new (class extends KotlinRandom {
    nextBits(bitCount: number): number {
      if (bitCount <= 0) return 0;
      const bits32 = (Math.floor(Math.random() * 0x10000) << 16) | Math.floor(Math.random() * 0x10000);
      return bitCount >= 32 ? bits32 | 0 : bits32 >>> (32 - bitCount);
    }
  })();

  /** Security review (1.0.38): a cryptographically secure source (Web Crypto getRandomValues), for anything that is a
   * secret (invite codes, ids that act as one). React Native needs a getRandomValues polyfill (expo-crypto). */
  static readonly secureRandom: KotlinRandom = new (class extends KotlinRandom {
    nextBits(bitCount: number): number {
      if (bitCount <= 0) return 0;
      const c = (globalThis as { crypto?: { getRandomValues(a: Uint32Array): Uint32Array } }).crypto;
      if (c === undefined) throw new Error('No secure random source (crypto.getRandomValues)');
      const bits32 = c.getRandomValues(new Uint32Array(1))[0]!;
      return bitCount >= 32 ? bits32 | 0 : bits32 >>> (32 - bitCount);
    }
  })();

  /** `nextInt()`, `nextInt(until)` or `nextInt(from, until)`, as in Kotlin: nextInt(10) is 0..9. */
  nextInt(fromOrUntil?: number, until?: number): number {
    if (fromOrUntil === undefined) return this.nextInt32();
    if (until === undefined) return this.nextIntRange(0, fromOrUntil);
    return this.nextIntRange(fromOrUntil, until);
  }

  private nextIntRange(from: number, until: number): number {
    if (until <= from) throw new RangeError(`Random range is empty: [${from}, ${until}).`);
    const n = (until - from) | 0;
    if (n > 0 || n === -0x80000000) {
      let rnd: number;
      if ((n & (-n | 0)) === n) {
        rnd = this.nextBits(n < 0 ? 31 : 31 - Math.clz32(n));
      } else {
        let v: number;
        let bits: number;
        do {
          bits = this.nextInt32() >>> 1;
          v = bits % n;
        } while (((bits - v + (n - 1)) | 0) < 0);
        rnd = v;
      }
      return (from + rnd) | 0;
    }
    for (;;) {
      const rnd = this.nextInt32();
      if (rnd >= from && rnd < until) return rnd;
    }
  }

  /** `nextLong()`. */
  nextLong(): bigint {
    const hi = BigInt(this.nextInt32());
    const lo = BigInt(this.nextInt32());
    return BigInt.asIntN(64, (hi << 32n) + lo);
  }

  /** `nextBoolean()`. */
  nextBoolean(): boolean {
    return this.nextBits(1) !== 0;
  }

  /** `nextDouble()`: 0.0 <= x < 1.0 from 53 random bits. */
  nextDouble(): number {
    const hi26 = this.nextBits(26);
    const low27 = this.nextBits(27);
    return (hi26 * 134217728 + low27) / 9007199254740992.0;
  }
}

/** kotlin.random.XorWowRandom. */
export class XorWowRandom extends KotlinRandom {
  private constructor(
    private x: number,
    private y: number,
    private z: number,
    private w: number,
    private v: number,
    private addend: number,
  ) {
    super();
    if ((x | y | z | w | v) === 0) throw new Error('Initial state must have at least one non-zero element.');
    for (let i = 0; i < 64; i++) this.nextInt32();
  }

  static seeded(seed1: number, seed2: number): XorWowRandom {
    return new XorWowRandom(seed1 | 0, seed2 | 0, 0, 0, ~seed1 | 0, ((seed1 << 10) ^ (seed2 >>> 4)) | 0);
  }

  protected override nextInt32(): number {
    let t = this.x;
    t = (t ^ (t >>> 2)) | 0;
    this.x = this.y;
    this.y = this.z;
    this.z = this.w;
    const v0 = this.v;
    this.w = v0;
    t = (t ^ (t << 1) ^ v0 ^ (v0 << 4)) | 0;
    this.v = t;
    this.addend = (this.addend + 362437) | 0;
    return (t + this.addend) | 0;
  }

  nextBits(bitCount: number): number {
    return ((this.nextInt32() >>> (32 - bitCount)) & (-bitCount >> 31)) | 0;
  }
}

/** Kotlin `MutableList.shuffle(random)`: for i from lastIndex down to 1, swap i with `random.nextInt(i + 1)`. */
export function kotlinShuffle<T>(list: T[], random: KotlinRandom): void {
  for (let i = list.length - 1; i >= 1; i--) {
    const j = random.nextInt(i + 1);
    const tmp = list[i]!;
    list[i] = list[j]!;
    list[j] = tmp;
  }
}

/** Kotlin `Iterable.shuffled(random)`. */
export function kotlinShuffled<T>(items: Iterable<T>, random: KotlinRandom): T[] {
  const out = [...items];
  kotlinShuffle(out, random);
  return out;
}
