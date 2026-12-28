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
  getDocsFromServer,
  Timestamp,
  type Firestore,
} from "firebase/firestore";
import { SHOP_ID, customersCollectionPath } from "./firestore-schema";

const KEY = "zeeshan-medical-khatta-sync-v1";
/** This device's place in the turn order for the repeat full download. */
const TURN_KEY = "zeeshan-medical-khatta-sync-turn-v1";
/** Each device repeats its full download once per cycle, as a safety net. */
const MIN_CYCLE_DAYS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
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

/** Day number, changing when Firestore's daily quota resets (about 08:00 UTC). */
const quotaDay = (time: number) => Math.floor((time - 8 * 60 * 60 * 1000) / DAY_MS);

export interface Turn {
  /** Position of this device in allowedDevices, and how many there are. */
  slot: number;
  devices: number;
  /** When that was last looked up. */
  day: number;
}

/**
 * Devices take turns, one per day, so their full downloads do not land on the
 * same day. A device that was not opened on its turn does it the next time.
 */
export function isFullDue(fullAt: number, turn: Turn | null, now = Date.now()): boolean {
  const today = quotaDay(now);
  const last = quotaDay(fullAt);
  if (last > today) return true; // the clock was moved back
  const cycle = Math.max(MIN_CYCLE_DAYS, turn?.devices ?? 0);
  if (!turn) return today - last >= cycle;
  const sinceMyTurn = (((today - turn.slot) % cycle) + cycle) % cycle;
  return last < today - sinceMyTurn;
}

function loadTurn(): Turn | null {
  try {
    const t = JSON.parse(window.localStorage.getItem(TURN_KEY) ?? "null") as Turn | null;
    return t && Number.isInteger(t.slot) && t.devices > 0 ? t : null;
  } catch {
    return null;
  }
}

/** Looks up the device list at most once a day (one read per listed device). */
async function refreshTurn(db: Firestore, uid: string): Promise<void> {
  const today = quotaDay(Date.now());
  if (loadTurn()?.day === today) return;
  try {
    const list = await getDocsFromServer(collection(db, `shops/${SHOP_ID}/allowedDevices`));
    const slot = list.docs
      .map((d) => d.id)
      .sort()
      .indexOf(uid);
    if (slot < 0) return;
    window.localStorage.setItem(TURN_KEY, JSON.stringify({ slot, devices: list.size, day: today }));
  } catch {
    /* offline: keep the turn already stored */
  }
}

export async function countCached(db: Firestore): Promise<number> {
  const [customers, entries] = await Promise.all([
    getDocsFromCache(collection(db, customersCollectionPath())),
    getDocsFromCache(collectionGroup(db, "entries")),
  ]);
  return customers.size + entries.size;
}

/** The saved state, or null when a full sync is needed. */
export async function loadSyncState(db: Firestore, uid: string): Promise<SyncState | null> {
  // Not awaited: it must never delay opening the app.
  void refreshTurn(db, uid);
  try {
    const s = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as SyncState | null;
    if (!s || s.uid !== uid || !Array.isArray(s.known)) return null;
    if (isFullDue(s.fullAt, loadTurn())) return null;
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
