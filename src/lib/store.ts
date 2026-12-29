import * as React from "react";
import {
  arrayRemove,
  arrayUnion,
  collection,
  doc,
  type Firestore,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  type Unsubscribe,
  updateDoc,
  where,
} from "firebase/firestore";
import { getFirebase } from "./firebase";
import { ensureSignedIn, getDeviceId } from "./auth";
import { getCurrentDevice } from "./activity";
import { clearSnapshot, loadSnapshot, saveSnapshot } from "./snapshot";
import { reportSync } from "./syncStatus";
import {
  clearSyncState,
  countCached,
  loadSyncState,
  saveSyncState,
  since,
  type SyncState,
} from "./deltaSync";
import { applyTheme, isThemeId, type ThemeId } from "./theme";
import {
  customerDocPath,
  customersCollectionPath,
  entriesCollectionPath,
  entryDocPath,
  historyCollectionPath,
  historyDocPath,
  paisaToRupees,
  rupeesToPaisa,
  settingsDocPath,
  type CustomerDoc,
  type EntryDoc,
  type HistoryDoc,
  type SettingsDoc,
} from "./firestore-schema";

// ---------------------------------------------------------------------------
// UNCHANGED from before Phase 2: every type, and every pure function that is
// part of the app's money/formatting/business logic. Byte-for-byte identical
// to the pre-migration version -- only their DATA SOURCE changes, further
// down in this file.
// ---------------------------------------------------------------------------

export type EntryType = "item" | "payment";

export interface Entry {
  id: string;
  type: EntryType;
  description: string;
  amount: number;
  date: string; // ISO
  /**
   * PAYMENT ENTRIES ONLY. The customer's total outstanding balance at the
   * exact moment this payment was recorded -- captured once, at that
   * moment, and never recalculated afterwards, so it stays a fixed
   * historical snapshot even as later items/payments are added or the
   * customer's current balanceOf() changes. Shown next to the entry as
   * "Balance: X, Paid: Y, Remaining: Z" (Z = balanceBefore - amount).
   * Optional/undefined for item entries and for payments recorded before
   * this feature existed -- those just render without the snapshot line,
   * no data migration needed.
   */
  balanceBefore?: number | undefined;
}

export interface Customer {
  id: string;
  name: string;
  contact: string;
  entries: Entry[];
  paidMonths: string[]; // e.g. "2026-08"
  updatedAt: string; // ISO
  /**
   * A customer is exactly one of three categories: defaulter, star
   * customer, or (when both flags below are absent/false) regular. The two
   * flags are kept mutually exclusive by every mutator below -- setting
   * one always clears the other in the same update -- so a customer is
   * never counted in two buckets on the dashboard.
   */
  /** Long-term non-payer. Missing/undefined === not a defaulter. */
  defaulter?: boolean;
  /** ISO time the defaulter flag was set (informational; not used in any total). */
  defaulterSince?: string | null;
  /** Pays on a regular monthly cycle. Missing/undefined === not a star customer. */
  starCustomer?: boolean;
}

export interface HistoryItem {
  id: string;
  at: string;
  text: string;
}

export interface Settings {
  theme: ThemeId;
  whatsapp: string;
}

export interface AppData {
  customers: Customer[];
  history: HistoryItem[];
  settings: Settings;
}

/**
 * Legacy localStorage key from the pre-Firestore version of this app. No
 * longer read or written by useAppStore() -- Firestore (with its own
 * IndexedDB-backed offline cache, configured in firebase.ts) is now the
 * single source of truth. Left defined (unused by this file) only as a
 * reference for a possible future one-time migration script -- see the
 * brief's Phase 7. Confirmed via git diff against the pre-Phase-2 commit
 * that no real data has ever been written under this key by this app in
 * production, per the "no real customer/ledger data exists yet" note from
 * the brief.
 */
const KEY = "zeeshan-medical-khatta-v1";

export const STORE_PASSWORD = "store123";

const defaultData: AppData = {
  customers: [],
  history: [],
  settings: { theme: "light", whatsapp: "" },
};

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export const monthKey = (d: Date | string = new Date()) => {
  const date = typeof d === "string" ? new Date(d) : d;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

export const fmtMoney = (n: number) =>
  "Rs " + Math.round(n).toLocaleString("en-PK", { maximumFractionDigits: 0 });

export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" });

export const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export const balanceOf = (c: Customer) =>
  c.entries.reduce((s, e) => s + (e.type === "item" ? e.amount : -e.amount), 0);

export const paidTotalOf = (c: Customer) =>
  c.entries.filter((e) => e.type === "payment").reduce((s, e) => s + e.amount, 0);

export const isDefaulter = (c: Customer) => c.defaulter === true;

export const isStarCustomer = (c: Customer) => c.starCustomer === true;

export const lastPaymentOf = (c: Customer) =>
  c.entries
    .filter((e) => e.type === "payment")
    .sort((a, b) => +new Date(b.date) - +new Date(a.date))[0];

/** Case-insensitive, whitespace-trimmed name match against a customer
 * list -- the single shared implementation of "is this name already
 * taken", used by both the create-customer and rename-customer duplicate
 * checks. `excludeId` lets a rename check against everyone EXCEPT the
 * customer being renamed, so fixing your own name's capitalization isn't
 * mistaken for a collision with yourself. Bulk Entry's customer combobox
 * has its own, separate exact-match logic (it searches the live list
 * directly) and is intentionally not touched here. */
export function findCustomerByName(
  customers: Customer[],
  name: string,
  excludeId?: string,
): Customer | undefined {
  const key = name.trim().toLowerCase();
  if (!key) return undefined;
  return customers.find((c) => c.id !== excludeId && c.name.trim().toLowerCase() === key);
}

// ---------------------------------------------------------------------------
// NEW in Phase 2: device-local theme persistence. `theme` is deliberately
// NOT synced to Firestore (unlike `whatsapp`, which is real shared shop
// data) -- see the OPEN QUESTION comment on SettingsDoc in firestore-schema.ts.
// Pre-migration, theme was already effectively device-local (each phone's
// browser had its own isolated localStorage, so one phone's dark-mode toggle
// never affected another). Syncing it now would be a NEW cross-device
// behavior nobody asked for, so it keeps its own small local-only key
// instead, separate from the legacy whole-blob KEY above.
// ---------------------------------------------------------------------------

const THEME_KEY = "zeeshan-medical-khatta-theme";

function loadLocalTheme(): Settings["theme"] {
  if (typeof window === "undefined") return defaultData.settings.theme;
  const v = window.localStorage.getItem(THEME_KEY);
  return isThemeId(v) ? v : defaultData.settings.theme;
}

function saveLocalTheme(theme: Settings["theme"]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Best-effort only -- worst case, theme just doesn't persist across a
    // reload on this device. Never something to surface to the shop owner.
  }
}

/** Firestore Timestamp -> ISO string, with a safe fallback for the rare case
 * of reading a doc whose serverTimestamp() sentinel hasn't resolved yet. */
function tsToIso(v: unknown): string {
  if (v instanceof Timestamp) return v.toDate().toISOString();
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// NEW in Phase 3: real-time sync via onSnapshot listeners, replacing Phase
// 2's one-time getDocs()/getDoc() fetch. This supersedes and REMOVES the
// Phase-2-fix cache-fallback wrappers (getDocsWithCacheFallback /
// getDocWithCacheFallback) that used to live here -- they are no longer
// needed, and for a good, source-verified reason, not just because
// onSnapshot is "the Phase 3 thing to do":
//
// onSnapshot listeners are documented, reliable-by-design cache-first reads.
// Unlike a one-time getDocs()/getDoc() promise (which has to make a binary
// "resolve or reject" decision and, per the bug found and fixed after Phase
// 2, could unreliably throw instead of falling back on a cold start while
// offline), a snapshot listener's whole purpose is to hand back whatever it
// currently knows immediately -- cached data first if that's all that's
// available -- and then push updates as the truth changes. There is no
// equivalent "give up and reject" failure mode for the ordinary offline
// case, so the exact bug fixed after Phase 2 structurally cannot recur here.
// (The listener's error callback below is reserved for genuine, different
// failures -- e.g. a permission-denied from security rules -- not ordinary
// offline reads.)
//
// This directly delivers the brief's real-time requirement: two customers
// subcollections are independent Firestore documents (per the schema
// finalized in Phase 1), so if Phone A and Phone B are both offline and add
// different entries for the same customer, each queues locally; whichever
// comes online first flushes to Firestore; the OTHER phone's entries
// listener for that same customer then fires again with the merged result
// the next time it's online -- no custom merge/diff code needed, no
// overwrite risk, because neither phone was ever writing to a shared array.
//
// Soft-delete filtering stays client-side (deleted === true -> skip) for the
// same reason as before: a where("deleted","==",false) clause combined with
// the orderBy() below would need a composite index, and at this app's scale
// (a few hundred customers at most, dozens of entries each) filtering the
// small number of soft-deleted docs out client-side costs nothing
// meaningful.
// ---------------------------------------------------------------------------

/**
 * Sets up every real-time listener useAppStore() needs (customers, a
 * dynamically-managed fan-out of one entries listener per customer, history,
 * settings) and wires them into the given React state setters. Returns a
 * single cleanup function that tears down every listener -- call it from the
 * owning effect's cleanup.
 *
 * Structured as a synchronous function that kicks off async setup
 * internally (rather than an async function itself) because a React effect
 * callback must return its cleanup function synchronously; the `cancelled`
 * flag guards every callback against firing after cleanup has already run,
 * covering the case where the component unmounts (or this effect re-runs)
 * before the async sign-in/listener-setup has finished.
 */
function subscribeAppData(
  setData: React.Dispatch<React.SetStateAction<AppData>>,
  setReady: React.Dispatch<React.SetStateAction<boolean>>,
  onLive: () => void,
  restart: () => void,
): () => void {
  let cancelled = false;
  const entriesUnsubs = new Map<string, Unsubscribe>();
  let customersUnsub: Unsubscribe | null = null;
  let historyUnsub: Unsubscribe | null = null;
  let settingsUnsub: Unsubscribe | null = null;

  // Listener results are collected here and published to the screen together,
  // so totals never "count up" one customer at a time.
  let customerList: Omit<Customer, "entries">[] | null = null;
  const entriesById = new Map<string, Entry[]>();
  let publishTimer: ReturnType<typeof setTimeout> | null = null;
  // If some customer's entries never arrive, stop waiting and show the rest.
  let waitedEnough = false;
  // Set when the server refuses this device; nothing is published after that.
  let denied = false;
  const giveUpTimer = setTimeout(() => {
    waitedEnough = true;
    schedulePublish();
  }, 15000);

  // Changes-only sync (see deltaSync.ts). `saved` is null during a full sync.
  let saved: SyncState | null = null;
  let uid = "";
  let listComplete = false;
  let customersAt = 0;
  let historyAt = 0;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let stateSaved = false;
  const known = new Set<string>();
  const serverUnsubs: Unsubscribe[] = [];
  const changedLedgers = new Set<string>();

  const newest = (
    docs: { metadata: { hasPendingWrites: boolean }; data: () => unknown }[],
    field: "updatedAt" | "at",
    start: number,
  ) =>
    docs.reduce((max, d) => {
      if (d.metadata.hasPendingWrites) return max;
      const t = (d.data() as Record<string, Timestamp | null | undefined>)[field];
      return t ? Math.max(max, t.toMillis()) : max;
    }, start);

  // Only once the server has confirmed everything may the next open skip it.
  function scheduleSaveState(db: Firestore) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const all = [...meta.values()];
      if (cancelled || denied || all.some((m) => m.fromCache || m.hasPendingWrites)) return;
      if (!saved && !listComplete) return;
      try {
        const docs = await countCached(db);
        if (cancelled || denied) return;
        saveSyncState({
          uid,
          fullAt: saved ? saved.fullAt : Date.now(),
          customersAt,
          historyAt,
          known: [...known],
          docs,
        });
      } catch (err) {
        console.error("[store] could not save sync state", err);
        return;
      }
      // After a full sync, switch straight to changes-only listening.
      if (!saved && !stateSaved) {
        stateSaved = true;
        restart();
      }
    }, 1500);
  }

  let database: Firestore | null = null;

  // "Synced" means: every listener's data is confirmed by the server and none
  // of this device's writes are still waiting to be sent.
  const meta = new Map<string, { fromCache: boolean; hasPendingWrites: boolean }>();
  function track(key: string, m: { fromCache: boolean; hasPendingWrites: boolean }) {
    meta.set(key, m);
    const all = [...meta.values()];
    reportSync({
      fromCache: all.some((x) => x.fromCache),
      pending: all.some((x) => x.hasPendingWrites),
    });
    if (database) scheduleSaveState(database);
  }

  function schedulePublish() {
    if (publishTimer || cancelled) return;
    publishTimer = setTimeout(publish, 30);
  }

  function publish() {
    publishTimer = null;
    const list = customerList;
    if (cancelled || denied || !list) return;
    const complete = list.every((c) => entriesById.has(c.id));
    if (!complete && !waitedEnough) return;
    setData((d) => {
      const previous = new Map(d.customers.map((c) => [c.id, c.entries]));
      return {
        ...d,
        customers: list.map((c) => ({
          ...c,
          entries: entriesById.get(c.id) ?? previous.get(c.id) ?? [],
        })),
      };
    });
    setReady(true);
    if (complete) {
      onLive();
      listComplete = true;
      if (!saved) {
        for (const c of list) known.add(c.id);
        if (database) scheduleSaveState(database);
      }
    }
  }

  function showEmptyFallback(accessDenied = false) {
    if (cancelled) return;
    if (accessDenied) {
      denied = true;
      clearSnapshot();
      clearSyncState();
    }
    // Unless access was refused, keep showing the copy saved on this device.
    setData((d) =>
      !accessDenied && d.customers.length
        ? d
        : { ...defaultData, settings: { ...defaultData.settings, theme: loadLocalTheme() } },
    );
    setReady(true);
  }

  async function start() {
    const services = getFirebase();
    if (!services) {
      showEmptyFallback(); // SSR, or missing VITE_FIREBASE_* config
      return;
    }

    try {
      uid = (await ensureSignedIn())?.uid ?? "";
    } catch (err) {
      console.error("[store] Firebase sign-in failed; showing empty state", err);
      showEmptyFallback();
      return;
    }

    if (cancelled) return;
    const { db } = services;

    saved = await loadSyncState(db, uid);
    if (cancelled) return;
    database = db;
    // In changes-only mode the listeners below read this device's cache, which
    // the server listeners at the end of this function keep up to date.
    const options = saved
      ? ({ includeMetadataChanges: true, source: "cache" } as const)
      : ({ includeMetadataChanges: true } as const);
    // A cache listener says nothing about the server, only about unsent writes.
    const view = (m: { fromCache: boolean; hasPendingWrites: boolean }) => ({
      fromCache: saved ? false : m.fromCache,
      hasPendingWrites: m.hasPendingWrites,
    });
    if (saved) {
      customersAt = saved.customersAt;
      historyAt = saved.historyAt;
      for (const id of saved.known) known.add(id);
      meta.set("changes", { fromCache: true, hasPendingWrites: false });
      meta.set("new-history", { fromCache: true, hasPendingWrites: false });
    }

    // Customers listener. Also owns the dynamic fan-out of per-customer
    // entries listeners: every time the customer LIST changes (a customer
    // added, soft-deleted, or otherwise no longer matching), it reconciles
    // which entries listeners should be active.
    customersUnsub = onSnapshot(
      query(collection(db, customersCollectionPath()), orderBy("createdAt", "desc")),
      options,
      (snap) => {
        if (cancelled) return;
        console.log(
          "[store] customers snapshot:",
          snap.docs.length,
          "docs, fromCache:",
          snap.metadata.fromCache,
        );
        track("customers", view(snap.metadata));
        if (!saved) customersAt = newest(snap.docs, "updatedAt", customersAt);
        // An empty answer from the local cache is not proof there are no
        // customers -- keep showing the saved copy until the server replies.
        if (!saved && snap.empty && snap.metadata.fromCache && !waitedEnough) return;

        // Newest-created first, as the screens expect.
        const currentIds = new Set<string>();
        const nextCustomers: Omit<Customer, "entries">[] = [];
        for (const cSnap of snap.docs) {
          const cData = cSnap.data() as CustomerDoc;
          if (cData.deleted) continue;
          currentIds.add(cSnap.id);
          nextCustomers.push({
            id: cSnap.id,
            name: cData.name,
            contact: cData.contact,
            paidMonths: cData.paidMonths ?? [],
            updatedAt: tsToIso(cData.updatedAt),
            defaulter: cData.defaulter === true,
            defaulterSince: cData.defaulter === true ? (cData.defaulterSince ?? null) : null,
            starCustomer: cData.starCustomer === true,
          });
        }
        customerList = nextCustomers;

        // Start an entries listener for any customer newly seen.
        for (const id of currentIds) {
          if (cancelled || entriesUnsubs.has(id)) continue;
          const unsub = onSnapshot(
            collection(db, entriesCollectionPath(id)),
            options,
            (eSnap) => {
              if (cancelled) return;
              track(id, view(eSnap.metadata));
              // A server confirmation with no changed entries must not redraw
              // the whole app: with many customers that takes a long time.
              if (entriesById.has(id) && eSnap.docChanges().length === 0) return;
              // No orderBy: LedgerScreen sorts by date itself.
              const entries: Entry[] = [];
              for (const ed of eSnap.docs) {
                const eData = ed.data() as EntryDoc;
                if (eData.deleted) continue;
                entries.push({
                  id: ed.id,
                  type: eData.type,
                  description: eData.description,
                  amount: paisaToRupees(eData.amountPaisa),
                  date: eData.date,
                  balanceBefore:
                    eData.balanceBeforePaisa != null
                      ? paisaToRupees(eData.balanceBeforePaisa)
                      : undefined,
                });
              }
              entriesById.set(id, entries);
              schedulePublish();
            },
            (err) => {
              console.error("[store] entries listener error for customer", id, err);
              if (err.code === "permission-denied") {
                showEmptyFallback(true);
                return;
              }
              entriesById.set(id, []);
              schedulePublish();
            },
          );
          entriesUnsubs.set(id, unsub);
        }

        // Stop listening to any customer no longer present (soft-deleted,
        // or otherwise gone) -- without this, entries listeners would leak
        // and keep firing for customers the UI no longer shows.
        for (const [id, unsub] of entriesUnsubs) {
          if (!currentIds.has(id)) {
            unsub();
            entriesUnsubs.delete(id);
            entriesById.delete(id);
            meta.delete(id);
          }
        }

        schedulePublish();
      },
      (err) => {
        // Reserved for a genuine failure (e.g. permission-denied) -- see the
        // block comment above for why the ordinary offline case doesn't
        // reach here the way it could with the old one-time fetch.
        console.error("[store] customers listener error; showing empty state", err);
        // permission-denied: e.g. this device was removed from allowedDevices
        showEmptyFallback(err.code === "permission-denied");
      },
    );

    // History: newest first, capped at 500 -- same cap as Phase 2, now kept
    // continuously up to date instead of only as of the last page load.
    historyUnsub = onSnapshot(
      query(collection(db, historyCollectionPath()), orderBy("at", "desc"), limit(500)),
      options,
      (snap) => {
        if (cancelled) return;
        track("history", view(snap.metadata));
        if (!saved) historyAt = newest(snap.docs, "at", historyAt);
        setData((d) => ({
          ...d,
          history: snap.docs.map((hd) => {
            const h = hd.data() as HistoryDoc;
            return { id: hd.id, at: tsToIso(h.at), text: h.text };
          }),
        }));
      },
      (err) => console.error("[store] history listener error", err),
    );

    // Settings: only `whatsapp` is remote/shared -- `theme` stays
    // device-local, same reasoning as Phase 2.
    settingsUnsub = onSnapshot(
      doc(db, settingsDocPath()),
      { includeMetadataChanges: true },
      (snap) => {
        if (cancelled) return;
        track("settings", snap.metadata);
        const remote = snap.exists() ? (snap.data() as SettingsDoc) : null;
        setData((d) => ({
          ...d,
          settings: { ...d.settings, whatsapp: remote?.whatsapp ?? d.settings.whatsapp },
        }));
      },
      (err) => console.error("[store] settings listener error", err),
    );

    if (saved) listenForChanges(db, saved);
  }

  /** Asks the server only for what changed; results land in the local cache. */
  function listenForChanges(db: Firestore, from: SyncState) {
    const onError = (err: { code: string }) => {
      console.error("[store] change listener error", err);
      if (err.code === "permission-denied") showEmptyFallback(true);
    };
    serverUnsubs.push(
      onSnapshot(
        query(
          collection(db, customersCollectionPath()),
          where("updatedAt", ">", since(from.customersAt)),
        ),
        { includeMetadataChanges: true },
        (snap) => {
          if (cancelled) return;
          for (const cSnap of snap.docs) {
            const id = cSnap.id;
            if ((cSnap.data() as CustomerDoc).deleted) {
              // Fetch the whole ledger again if this customer is restored.
              known.delete(id);
              continue;
            }
            if (changedLedgers.has(id)) continue;
            changedLedgers.add(id);
            const whole = !known.has(id);
            const ledger = collection(db, entriesCollectionPath(id));
            meta.set(`new-${id}`, { fromCache: true, hasPendingWrites: false });
            serverUnsubs.push(
              onSnapshot(
                whole ? ledger : query(ledger, where("updatedAt", ">", since(from.customersAt))),
                { includeMetadataChanges: true },
                (eSnap) => {
                  if (cancelled) return;
                  if (!eSnap.metadata.fromCache) known.add(id);
                  track(`new-${id}`, eSnap.metadata);
                },
                onError,
              ),
            );
          }
          customersAt = newest(snap.docs, "updatedAt", customersAt);
          track("changes", snap.metadata);
        },
        onError,
      ),
    );
    serverUnsubs.push(
      onSnapshot(
        query(
          collection(db, historyCollectionPath()),
          where("at", ">", since(from.historyAt)),
          orderBy("at", "desc"),
          limit(500),
        ),
        { includeMetadataChanges: true },
        (snap) => {
          if (cancelled) return;
          historyAt = newest(snap.docs, "at", historyAt);
          track("new-history", snap.metadata);
        },
        onError,
      ),
    );
  }

  void start();

  return () => {
    cancelled = true;
    clearTimeout(giveUpTimer);
    if (publishTimer) clearTimeout(publishTimer);
    if (saveTimer) clearTimeout(saveTimer);
    for (const unsub of serverUnsubs) unsub();
    customersUnsub?.();
    historyUnsub?.();
    settingsUnsub?.();
    for (const unsub of entriesUnsubs.values()) unsub();
    entriesUnsubs.clear();
  };
}

// ---------------------------------------------------------------------------
// NEW in Phase 2: one small, targeted Firestore write per mutation -- never a
// whole-AppData-blob overwrite (that whole-blob-on-every-change pattern was
// audit Risk #3, exactly what this migration exists to fix). Every one of
// these fails soft: it logs and returns, never throws into the caller. The
// optimistic local setData() call (in each mutator below) is already what
// the UI is showing by the time these run -- a failed background sync is a
// "will retry / needs investigation" situation, not a reason to interrupt
// whatever the shop owner is doing.
//
// deviceId (auth.ts) is stamped on every entry write, diagnostic-only, per
// firestore-schema.ts -- never read back into the UI anywhere in this file.
// ---------------------------------------------------------------------------

async function fsCreateCustomer(customerId: string, name: string, contact: string) {
  const services = getFirebase();
  if (!services) return;
  try {
    await setDoc(doc(services.db, customerDocPath(customerId)), {
      name,
      contact,
      paidMonths: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      deleted: false,
      deletedAt: null,
    });
  } catch (err) {
    console.error("[store] Firestore: create customer failed", customerId, err);
  }
}

/** Soft delete only -- never a real Firestore document delete. The drafted
 * firestore.rules (Phase 1) enforce allow delete: if false on this
 * collection, so a real delete call here would be rejected anyway once
 * those rules are live; this keeps the client's own behavior consistent
 * with that, closing audit Risk #2 (delete-vs-concurrent-offline-edit). */
async function fsSoftDeleteCustomer(customerId: string) {
  const services = getFirebase();
  if (!services) return;
  try {
    await updateDoc(doc(services.db, customerDocPath(customerId)), {
      deleted: true,
      deletedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.error("[store] Firestore: soft-delete customer failed", customerId, err);
  }
}

// ---------------------------------------------------------------------------
// Recover Deleted Credits (Settings -> Recover Deleted Credits). One-time,
// on-demand reads only -- deliberately NOT a permanent onSnapshot listener
// like the rest of this file, since browsing deleted customers is a rare
// admin lookup, not something the rest of the app needs live. This does not
// add, remove, or alter any existing listener or offline-cache behavior.
//
// Restoring is a single updateDoc flipping `deleted` back to false on the
// SAME customer doc/id above -- fsSoftDeleteCustomer never touches the
// entries subcollection, so restoring never needs to either. Once the flag
// flips, the customers onSnapshot listener already running in
// subscribeAppData picks the customer back up on its very next snapshot
// (the `if (cData.deleted) continue` check above simply stops skipping it)
// and starts a fresh entries listener for it, which reads the SAME,
// never-touched entries subcollection. The customer's complete ledger and
// exact prior balance reappear automatically, with no entry-level writes
// here at all -- so there is no way for this to duplicate or alter a single
// entry, and no second balance-calculation system: balanceOf/paidTotalOf
// keep computing everything from the same entries array as always.
// ---------------------------------------------------------------------------

export interface DeletedCustomer extends Customer {
  deletedAt: string;
}

/** One-time read of every soft-deleted customer, plus each one's existing
 * (untouched, never-deleted) entries, so the Recover Deleted Credits screen
 * has enough to show a safe identifying summary (name/contact/balance)
 * before anyone commits to restoring a specific record. */
export async function fetchDeletedCustomers(): Promise<DeletedCustomer[]> {
  const services = getFirebase();
  if (!services) return [];
  const { db } = services;
  try {
    const snap = await getDocs(
      query(collection(db, customersCollectionPath()), where("deleted", "==", true)),
    );
    // All ledgers are asked for together: one at a time, every deleted
    // customer added a full network round trip.
    const results = await Promise.all(
      snap.docs.map(async (cSnap): Promise<DeletedCustomer> => {
        const cData = cSnap.data() as CustomerDoc;
        const eSnap = await getDocs(collection(db, entriesCollectionPath(cSnap.id)));
        const entries: Entry[] = [];
        for (const ed of eSnap.docs) {
          const eData = ed.data() as EntryDoc;
          if (eData.deleted) continue;
          entries.push({
            id: ed.id,
            type: eData.type,
            description: eData.description,
            amount: paisaToRupees(eData.amountPaisa),
            date: eData.date,
            balanceBefore:
              eData.balanceBeforePaisa != null
                ? paisaToRupees(eData.balanceBeforePaisa)
                : undefined,
          });
        }
        return {
          id: cSnap.id,
          name: cData.name,
          contact: cData.contact,
          paidMonths: cData.paidMonths ?? [],
          updatedAt: tsToIso(cData.updatedAt),
          entries,
          deletedAt: tsToIso(cData.deletedAt),
        };
      }),
    );
    return results;
  } catch (err) {
    console.error("[store] Firestore: fetch deleted customers failed", err);
    return [];
  }
}

/** Restores a soft-deleted customer -- same document, same id. Mirrors
 * fsSoftDeleteCustomer's write shape in reverse; never touches entries. */
async function fsRestoreCustomer(customerId: string) {
  const services = getFirebase();
  if (!services) return;
  try {
    await updateDoc(doc(services.db, customerDocPath(customerId)), {
      deleted: false,
      deletedAt: null,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.error("[store] Firestore: restore customer failed", customerId, err);
  }
}

/**
 * Sets the customer's category (see the comment on Customer.defaulter/
 * starCustomer). Always writes all three fields together so "defaulter"
 * and "starCustomer" can never both end up true, even if the app closes
 * mid-write and a stale local optimistic update lingers. Only ever touches
 * these fields on the customer doc -- never entries -- so balances are
 * unaffected.
 */
async function fsSetCategory(
  customerId: string,
  category: "regular" | "defaulter" | "star",
  since: string | null,
) {
  const services = getFirebase();
  if (!services) return;
  try {
    await updateDoc(doc(services.db, customerDocPath(customerId)), {
      defaulter: category === "defaulter",
      defaulterSince: category === "defaulter" ? since : null,
      starCustomer: category === "star",
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.error("[store] Firestore: set category failed", customerId, err);
  }
}

async function fsTouchCustomer(customerId: string) {
  const services = getFirebase();
  if (!services) return;
  try {
    await updateDoc(doc(services.db, customerDocPath(customerId)), {
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.error("[store] Firestore: touch customer failed", customerId, err);
  }
}

/**
 * NEW in Phase 4 (§6a "Manage Credit Owners"): metadata-only update to a
 * customer's name/contact. Writes ONLY to the customer doc itself -- never
 * touches the entries subcollection, never recomputes anything derived from
 * entries (balanceOf etc. stay 100% derived from entries, unaffected by
 * this). Per the brief: "Editing a customer's info must not touch or
 * recompute their financial history/outstanding balance."
 */
async function fsUpdateCustomerInfo(
  customerId: string,
  patch: { name?: string; contact?: string },
) {
  const services = getFirebase();
  if (!services) return;
  const fsPatch: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.name !== undefined) fsPatch["name"] = patch.name;
  if (patch.contact !== undefined) fsPatch["contact"] = patch.contact;
  try {
    await updateDoc(doc(services.db, customerDocPath(customerId)), fsPatch);
  } catch (err) {
    console.error("[store] Firestore: update customer info failed", customerId, err);
  }
}

async function fsCreateEntry(customerId: string, entryId: string, entry: Omit<Entry, "id">) {
  const services = getFirebase();
  if (!services) return;
  try {
    await setDoc(doc(services.db, entryDocPath(customerId, entryId)), {
      type: entry.type,
      description: entry.description,
      amountPaisa: rupeesToPaisa(entry.amount),
      date: entry.date,
      balanceBeforePaisa: entry.balanceBefore != null ? rupeesToPaisa(entry.balanceBefore) : null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      deviceId: getDeviceId(),
      deleted: false,
      deletedAt: null,
    });
  } catch (err) {
    console.error("[store] Firestore: create entry failed", customerId, entryId, err);
  }
}

async function fsUpdateEntry(customerId: string, entryId: string, patch: Partial<Entry>) {
  const services = getFirebase();
  if (!services) return;
  const fsPatch: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.description !== undefined) fsPatch["description"] = patch.description;
  if (patch.amount !== undefined) fsPatch["amountPaisa"] = rupeesToPaisa(patch.amount);
  if (patch.date !== undefined) fsPatch["date"] = patch.date;
  if (patch.type !== undefined) fsPatch["type"] = patch.type;
  try {
    await updateDoc(doc(services.db, entryDocPath(customerId, entryId)), fsPatch);
  } catch (err) {
    console.error("[store] Firestore: update entry failed", customerId, entryId, err);
  }
}

/** Soft delete only -- same reasoning as fsSoftDeleteCustomer, above. */
async function fsSoftDeleteEntry(customerId: string, entryId: string) {
  const services = getFirebase();
  if (!services) return;
  try {
    await updateDoc(doc(services.db, entryDocPath(customerId, entryId)), {
      deleted: true,
      deletedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.error("[store] Firestore: soft-delete entry failed", customerId, entryId, err);
  }
}

/** arrayUnion is a server-side atomic add -- safe if two devices mark the
 * same or different months paid for the same customer while both offline;
 * neither write can clobber the other the way a read-modify-write of the
 * whole array could. */
async function fsMarkPaid(customerId: string, month: string) {
  const services = getFirebase();
  if (!services) return;
  try {
    await updateDoc(doc(services.db, customerDocPath(customerId)), {
      paidMonths: arrayUnion(month),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.error("[store] Firestore: mark paid failed", customerId, month, err);
  }
}

/** arrayRemove is the atomic counterpart to arrayUnion above -- same
 * offline/concurrent-write safety, just removing instead of adding. Only
 * ever touches the paidMonths field; never touches entries, so no
 * payment/recovery ledger data is affected by undoing a paid month. */
async function fsMarkUnpaid(customerId: string, month: string) {
  const services = getFirebase();
  if (!services) return;
  try {
    await updateDoc(doc(services.db, customerDocPath(customerId)), {
      paidMonths: arrayRemove(month),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.error("[store] Firestore: mark unpaid failed", customerId, month, err);
  }
}

async function fsUpdateSharedSettings(patch: Partial<Pick<SettingsDoc, "whatsapp">>) {
  const services = getFirebase();
  if (!services) return;
  try {
    await setDoc(doc(services.db, settingsDocPath()), patch, { merge: true });
  } catch (err) {
    console.error("[store] Firestore: update settings failed", err);
  }
}

async function fsAddHistory(historyId: string, text: string) {
  const services = getFirebase();
  if (!services) return;
  try {
    const dev = getCurrentDevice();
    await setDoc(doc(services.db, historyDocPath(historyId)), {
      text,
      at: serverTimestamp(),
      ...(dev.uid ? { deviceUid: dev.uid } : {}),
      ...(dev.name ? { deviceName: dev.name } : {}),
    });
  } catch (err) {
    console.error("[store] Firestore: add history failed", historyId, err);
  }
}

// ---------------------------------------------------------------------------
// useAppStore() -- same external shape as before Phase 2:
// { data, ready, addCustomer, deleteCustomer, addEntry, editEntry,
//   removeEntry, markPaid, setSettings, log }. No component needs to change
// how it calls this hook.
// ---------------------------------------------------------------------------

export function useAppStore() {
  // BUG FIX: theme is device-local (never synced via Firestore, by design --
  // see loadLocalTheme/saveLocalTheme above), and saving it always worked
  // (setSettings calls saveLocalTheme on every theme change) -- but RESTORING
  // it on a normal successful load did not. defaultData hardcodes theme to
  // "light", and every onSnapshot listener in subscribeAppData only ever
  // touches the fields it's actually responsible for (customers, history,
  // whatsapp), correctly leaving `settings.theme` untouched on every update
  // -- which is fine ONCE it starts correct, but nothing on the success path
  // ever called loadLocalTheme() to seed it in the first place. Only the
  // failure-path showEmptyFallback() did. Net effect: reloading always
  // silently reverted to "light" regardless of what was saved.
  //
  // Fix: seed the theme from localStorage in the initial state itself, via
  // useState's lazy-initializer form (a function, evaluated once on mount,
  // before the first paint) -- not a separate effect, so there's no extra
  // render/flash where the wrong theme is briefly shown before correcting.
  // loadLocalTheme() already safely returns the default during SSR (guarded
  // by `typeof window === "undefined"`), so this is SSR-safe unchanged.
  // Touches zero Firestore/listener code -- purely local initial state.
  const [data, setData] = React.useState<AppData>(() => ({
    ...defaultData,
    settings: { ...defaultData.settings, theme: loadLocalTheme() },
  }));
  const [ready, setReady] = React.useState(false);
  // True once complete live data has arrived; only then is a copy saved.
  const [live, setLive] = React.useState(false);
  // Bumped to restart the listeners after a full sync.
  const [round, setRound] = React.useState(0);

  // Always mirrors the latest rendered data, updated synchronously during
  // render (not via an effect) so mutators can read the CURRENT customer
  // list synchronously for a Firestore write's text (e.g. a customer's name
  // for a history entry) without depending on React state-updater timing --
  // see addCustomer/deleteCustomer below for why this is needed now that
  // there's a real async write alongside the optimistic local update.
  const dataRef = React.useRef(data);
  dataRef.current = data;

  // Show the copy saved on this device straight away; live data replaces it.
  React.useLayoutEffect(() => {
    const saved = loadSnapshot();
    if (!saved) return;
    setData((d) => ({ ...d, ...saved, settings: { ...saved.settings, theme: d.settings.theme } }));
  }, []);

  React.useEffect(() => {
    return subscribeAppData(
      setData,
      setReady,
      () => setLive(true),
      () => setRound((n) => n + 1),
    );
  }, [round]);

  React.useEffect(() => {
    if (!live) return;
    const t = setTimeout(() => saveSnapshot(data), 1000);
    return () => clearTimeout(t);
  }, [data, live]);

  React.useEffect(() => {
    applyTheme(data.settings.theme);
  }, [data.settings.theme]);

  const log = React.useCallback((text: string) => {
    const id = uid();
    const at = new Date().toISOString();
    setData((d) => ({ ...d, history: [{ id, at, text }, ...d.history].slice(0, 500) }));
    void fsAddHistory(id, text);
  }, []);

  const updateCustomer = React.useCallback((id: string, fn: (c: Customer) => Customer) => {
    setData((d) => ({
      ...d,
      customers: d.customers.map((c) =>
        c.id === id ? { ...fn(c), updatedAt: new Date().toISOString() } : c,
      ),
    }));
  }, []);

  const api = React.useMemo(
    () => ({
      addCustomer(name: string, contact: string) {
        const c: Customer = {
          id: uid(),
          name,
          contact,
          entries: [],
          paidMonths: [],
          updatedAt: new Date().toISOString(),
        };
        setData((d) => ({ ...d, customers: [c, ...d.customers] }));
        log(`Created new ledger for ${name}`);
        void fsCreateCustomer(c.id, name, contact);
        return c;
      },
      deleteCustomer(id: string) {
        const name = dataRef.current.customers.find((x) => x.id === id)?.name;
        setData((d) => {
          const c = d.customers.find((x) => x.id === id);
          return {
            ...d,
            customers: d.customers.filter((x) => x.id !== id),
            history: c
              ? [
                  { id: uid(), at: new Date().toISOString(), text: `Deleted ledger of ${c.name}` },
                  ...d.history,
                ]
              : d.history,
          };
        });
        void fsSoftDeleteCustomer(id);
        if (name) void fsAddHistory(uid(), `Deleted ledger of ${name}`);
      },
      addEntry(customerId: string, entry: Omit<Entry, "id">) {
        const e: Entry = { ...entry, id: uid() };
        updateCustomer(customerId, (c) => ({ ...c, entries: [...c.entries, e] }));
        const name = dataRef.current.customers.find((c) => c.id === customerId)?.name ?? "";
        const historyText =
          entry.type === "payment"
            ? `Recorded payment ${fmtMoney(entry.amount)} in ${name}'s ledger`
            : `Added "${entry.description}" ${fmtMoney(entry.amount)} in ${name}'s ledger`;
        setData((d) => ({
          ...d,
          history: [{ id: uid(), at: new Date().toISOString(), text: historyText }, ...d.history],
        }));
        void fsCreateEntry(customerId, e.id, entry);
        void fsTouchCustomer(customerId);
        void fsAddHistory(uid(), historyText);
      },
      editEntry(customerId: string, entryId: string, patch: Partial<Entry>) {
        updateCustomer(customerId, (c) => ({
          ...c,
          entries: c.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e)),
        }));
        void fsUpdateEntry(customerId, entryId, patch);
        void fsTouchCustomer(customerId);
        const cust = dataRef.current.customers.find((c) => c.id === customerId);
        const ent = cust?.entries.find((e) => e.id === entryId);
        const what =
          ent && patch.amount !== undefined
            ? `amount of "${ent.description || ent.type}" from ${fmtMoney(ent.amount)} to ${fmtMoney(patch.amount)}`
            : ent && patch.description !== undefined
              ? `description "${ent.description}" to "${patch.description}"`
              : "an entry";
        log(`Edited ${what} in ${cust?.name ?? "a"}'s ledger`);
      },
      removeEntry(customerId: string, entryId: string) {
        const cust = dataRef.current.customers.find((c) => c.id === customerId);
        const ent = cust?.entries.find((e) => e.id === entryId);
        updateCustomer(customerId, (c) => ({
          ...c,
          entries: c.entries.filter((e) => e.id !== entryId),
        }));
        log(
          ent && cust
            ? `Deleted ${ent.type === "payment" ? "payment" : `"${ent.description}"`} ${fmtMoney(ent.amount)} from ${cust.name}'s ledger`
            : `Erased an entry from a ledger`,
        );
        void fsSoftDeleteEntry(customerId, entryId);
        void fsTouchCustomer(customerId);
      },
      markPaid(customerId: string, month: string) {
        updateCustomer(customerId, (c) => ({
          ...c,
          paidMonths: c.paidMonths.includes(month) ? c.paidMonths : [...c.paidMonths, month],
        }));
        log(`Marked ${month} as paid`);
        void fsMarkPaid(customerId, month);
      },
      markUnpaid(customerId: string, month: string) {
        updateCustomer(customerId, (c) => ({
          ...c,
          paidMonths: c.paidMonths.filter((m) => m !== month),
        }));
        log(`Marked ${month} as unpaid`);
        void fsMarkUnpaid(customerId, month);
      },
      markDefaulter(customerId: string) {
        const name = dataRef.current.customers.find((x) => x.id === customerId)?.name ?? "";
        const since = new Date().toISOString();
        updateCustomer(customerId, (c) => ({
          ...c,
          defaulter: true,
          defaulterSince: since,
          starCustomer: false,
        }));
        log(`Marked ${name} as defaulter`);
        void fsSetCategory(customerId, "defaulter", since);
      },
      unmarkDefaulter(customerId: string) {
        const name = dataRef.current.customers.find((x) => x.id === customerId)?.name ?? "";
        updateCustomer(customerId, (c) => ({ ...c, defaulter: false, defaulterSince: null }));
        log(`Removed defaulter mark from ${name}`);
        void fsSetCategory(customerId, "regular", null);
      },
      markStarCustomer(customerId: string) {
        const name = dataRef.current.customers.find((x) => x.id === customerId)?.name ?? "";
        updateCustomer(customerId, (c) => ({
          ...c,
          starCustomer: true,
          defaulter: false,
          defaulterSince: null,
        }));
        log(`Marked ${name} as star customer`);
        void fsSetCategory(customerId, "star", null);
      },
      unmarkStarCustomer(customerId: string) {
        const name = dataRef.current.customers.find((x) => x.id === customerId)?.name ?? "";
        updateCustomer(customerId, (c) => ({ ...c, starCustomer: false }));
        log(`Removed star customer mark from ${name}`);
        void fsSetCategory(customerId, "regular", null);
      },
      setSettings(patch: Partial<Settings>) {
        setData((d) => ({ ...d, settings: { ...d.settings, ...patch } }));
        if (patch.theme !== undefined) saveLocalTheme(patch.theme);
        if (patch.whatsapp !== undefined) void fsUpdateSharedSettings({ whatsapp: patch.whatsapp });
      },
      updateCustomerInfo(customerId: string, patch: { name?: string; contact?: string }) {
        updateCustomer(customerId, (c) => ({
          ...c,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.contact !== undefined ? { contact: patch.contact } : {}),
        }));
        void fsUpdateCustomerInfo(customerId, patch);
      },
      // No local optimistic customer-list update here, unlike the other
      // mutators above: a soft-deleted customer was never present in
      // data.customers to begin with (subscribeAppData filters it out), so
      // there is nothing to add to optimistically. The already-running
      // customers listener adds it back on its own next snapshot once the
      // Firestore write below lands -- see the block comment above
      // fsRestoreCustomer in this file for why that also brings the
      // customer's entries back automatically. The Recover Deleted Credits
      // screen removes it from its own local (one-time-fetched) list right
      // after calling this, so it disappears from that screen immediately.
      restoreCustomer(id: string, name: string) {
        void fsRestoreCustomer(id);
        log(`Customer "${name}" restored from deleted credits`);
      },
      log,
    }),
    [log, updateCustomer],
  );

  return { data, ready, ...api };
}

export type Store = ReturnType<typeof useAppStore>;
