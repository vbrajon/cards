/**
 * Deterministic Seeded PRNG (Mulberry32) for 100% reproducible shuffles, AI decisions & replays.
 */
export class SeededRNG {
  private state: number;

  constructor(seed: number = Date.now()) {
    this.state = seed >>> 0;
    if (this.state === 0) this.state = 0x9e3779b9;
  }

  /** Returns a float in [0, 1) */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [0, max) */
  int(max: number): number {
    if (max <= 0) return 0;
    return Math.floor(this.next() * max);
  }

  /** Returns an integer in [min, max] inclusive */
  range(min: number, max: number): number {
    return min + this.int(max - min + 1);
  }

  /** Picks a random element from a non-empty array */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error("Cannot pick from empty array");
    }
    return items[this.int(items.length)]!;
  }

  /** Returns a new shuffled copy using Fisher-Yates */
  shuffle<T>(items: readonly T[]): T[] {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      const tmp = arr[i]!;
      arr[i] = arr[j]!;
      arr[j] = tmp;
    }
    return arr;
  }

  /** Fork a child RNG deterministically */
  fork(): SeededRNG {
    return new SeededRNG((this.next() * 0xffffffff) >>> 0);
  }

  /** Export internal seed state for immutable state serialization */
  getState(): number {
    return this.state;
  }

  static fromState(state: number): SeededRNG {
    const rng = new SeededRNG(1);
    rng.state = state >>> 0;
    return rng;
  }
}
