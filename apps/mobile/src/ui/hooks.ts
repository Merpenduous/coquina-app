// React glue for the core's observables: a StateFlow, or a Room-style `observe(onValue)` that returns a Closeable.
import type { Closeable, StateFlow } from '@coquina/core';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/** The flow's value now, re-rendering on every change. */
export function useStateFlow<T>(flow: StateFlow<T>): T {
  const [value, setValue] = useState<T>(() => flow.value);
  useEffect(() => {
    const sub = flow.subscribe(setValue);
    return () => sub.close();
  }, [flow]);
  return value;
}

/** A query that calls back now and after every write it depends on. deps re-subscribe it. A function as `initial`
 * is called once, on the first render (as useState), so a database read there is not repeated on every render. */
export function useObserved<T>(subscribe: (onValue: (v: T) => void) => Closeable, initial: T | (() => T), deps: readonly unknown[]): T {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    const sub = subscribe(setValue);
    return () => sub.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}

/** A callback whose identity never changes but which always runs the latest `fn` (React's useEffectEvent), so a
 * memo'd screen kept alive under another one is not re-rendered just because its parent made new closures. */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}

/** False while a kept-alive screen is hidden under another one (App keeps the tabs mounted so going back is instant):
 * a hidden screen must not take the back button or anything else meant for the screen on show. */
export const ScreenVisible = createContext(true);
export const useScreenVisible = (): boolean => useContext(ScreenVisible);
