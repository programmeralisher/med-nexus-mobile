import * as React from "react";

export interface SyncState {
  /** Some data on screen has not been confirmed by the server yet. */
  fromCache: boolean;
  /** Some changes made on this device have not reached the server yet. */
  pending: boolean;
}

let state: SyncState = { fromCache: true, pending: false };
const listeners = new Set<() => void>();

export function reportSync(next: SyncState): void {
  if (next.fromCache === state.fromCache && next.pending === state.pending) return;
  state = next;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useSyncState(): SyncState {
  return React.useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}
