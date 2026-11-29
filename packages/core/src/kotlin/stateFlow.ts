// kotlinx.coroutines StateFlow / MutableStateFlow (the StateFlow part of coquina_flutter lib/domain/kotlin_compat.dart),
// as a plain observable: `subscribe` calls back with the current value at once, then with every change. Setting a value
// equal to the current one emits nothing, as in Kotlin; equality is `===` unless an `equals` is given (data classes
// here are plain objects, so pass their equality function where Kotlin's `==` compares by value).
import type { Closeable } from '../cooktogether/cookTogether';

export interface StateFlow<T> {
  readonly value: T;
  /** Emits the current value at once, then every change. Close to stop. */
  subscribe(onValue: (value: T) => void): Closeable;
}

export class MutableStateFlow<T> implements StateFlow<T> {
  private current: T;
  private readonly listeners = new Set<(value: T) => void>();

  constructor(
    initial: T,
    private readonly equals: (a: T, b: T) => boolean = (a, b) => a === b,
  ) {
    this.current = initial;
  }

  get value(): T {
    return this.current;
  }

  set value(next: T) {
    if (this.equals(next, this.current)) return;
    this.current = next;
    for (const l of [...this.listeners]) if (this.listeners.has(l)) l(next);
  }

  subscribe(onValue: (value: T) => void): Closeable {
    // A fresh wrapper per subscription, so subscribing the same function twice gives two independent handles.
    const l = (v: T): void => onValue(v);
    this.listeners.add(l);
    onValue(this.current);
    return { close: () => void this.listeners.delete(l) };
  }

  /** Kotlin `compareAndSet(expect, update)`. */
  compareAndSet(expect: T, update: T): boolean {
    if (!this.equals(this.current, expect)) return false;
    this.value = update;
    return true;
  }

  /** Kotlin `update { ... }`. */
  update(f: (value: T) => T): void {
    this.value = f(this.current);
  }

  /** Kotlin `asStateFlow()`: a read-only view. */
  asStateFlow(): StateFlow<T> {
    const flow = this;
    return {
      get value(): T {
        return flow.current;
      },
      subscribe: (cb: (value: T) => void): Closeable => flow.subscribe(cb),
    };
  }
}
