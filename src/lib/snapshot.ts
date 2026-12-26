/**
 * A copy of the last fully loaded data, kept on this device only so the screens
 * can show correct totals the moment the app opens. It is for display: all
 * saving and syncing is still done by Firestore.
 */
import type { AppData } from "./store";

const KEY = "zeeshan-medical-khatta-snapshot-v1";

export function loadSnapshot(): Pick<AppData, "customers" | "history" | "settings"> | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    return Array.isArray(saved?.customers) ? saved : null;
  } catch {
    return null;
  }
}

export function saveSnapshot({ customers, history, settings }: AppData): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ customers, history, settings }));
  } catch {
    // Storage full: drop the old copy rather than show outdated totals.
    clearSnapshot();
  }
}

export function clearSnapshot(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
}
