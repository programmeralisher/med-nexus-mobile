/**
 * Changes-only sync, to keep Firestore reads low.
 *
 * A "full" sync listens to every document, as the app always did. Once the
 * server has confirmed one, later opens read the documents from this device's
 * Firestore cache (free) and ask the server only for what has changed since.
 *
 * This relies on two things the app already does: every change to a customer or
 * to their ledger stamps the customer's `updatedAt` with server time, and
 * deleting only marks a document as deleted.
 */
import {
  collection,
  collectionGroup,
  getDocsFromCache,
  Timestamp,
  type Firestore,
} from "firebase/firestore";
import { customersCollectionPath } from "./firestore-schema";

const KEY = "zeeshan-medical-khatta-sync-v1";
/** A full download is repeated this often, as a safety net. */
const FULL_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
/** Ask for a little more than needed, so nothing falls between two syncs. */
const OVERLAP_MS = 5 * 60 * 1000;

export interface SyncState {
  uid: string;
  fullAt: number;
  /** Newest server time seen on a customer / on a history line. */
  customersAt: number;
  historyAt: number;
  /** Customers whose whole ledger is on this device. */
  known: string[];
  /** How many customer + entry documents the cache held. */
  docs: number;
}

export const since = (at: number) => Timestamp.fromMillis(Math.max(0, at - OVERLAP_MS));

export async function countCached(db: Firestore): Promise<number> {
  const [customers, entries] = await Promise.all([
    getDocsFromCache(collection(db, customersCollectionPath())),
    getDocsFromCache(collectionGroup(db, "entries")),
  ]);
  return customers.size + entries.size;
}

/** The saved state, or null when a full sync is needed. */
export async function loadSyncState(db: Firestore, uid: string): Promise<SyncState | null> {
  try {
    const s = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as SyncState | null;
    if (!s || s.uid !== uid || !Array.isArray(s.known)) return null;
    if (Date.now() - s.fullAt > FULL_EVERY_MS || Date.now() < s.fullAt) return null;
    // Cache cleared or trimmed by the phone: download everything again.
    return (await countCached(db)) >= s.docs ? s : null;
  } catch {
    return null;
  }
}

export function saveSyncState(s: SyncState): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    clearSyncState();
  }
}

export function clearSyncState(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
}
