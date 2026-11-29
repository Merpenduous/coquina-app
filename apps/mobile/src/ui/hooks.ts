// React glue for the core's observables: a StateFlow, or a Room-style `observe(onValue)` that returns a Closeable.
import type { Closeable, StateFlow } from '@coquina/core';
import { useEffect, useState } from 'react';

/** The flow's value now, re-rendering on every change. */
export function useStateFlow<T>(flow: StateFlow<T>): T {
  const [value, setValue] = useState<T>(() => flow.value);
  useEffect(() => {
    const sub = flow.subscribe(setValue);
    return () => sub.close();
  }, [flow]);
  return value;
}

/** A query that calls back now and after every write it depends on. deps re-subscribe it. */
export function useObserved<T>(subscribe: (onValue: (v: T) => void) => Closeable, initial: T, deps: readonly unknown[]): T {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    const sub = subscribe(setValue);
    return () => sub.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}
