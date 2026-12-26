import * as React from "react";
import {
  collection,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { getFirebase } from "./firebase";
import { ensureSignedIn } from "./auth";
import { SHOP_ID, paisaToRupees, rupeesToPaisa } from "./firestore-schema";

/**
 * Personal "Additional Notes": each note is its own small named ledger.
 *
 * Deliberately kept OUT of useAppStore / AppData, so these amounts can never
 * appear in the dashboard, reports or PDFs.
 *
 * Storage: docs "note_<id>" in the existing `settings` collection (no rules
 * change needed). `text` is the name; `lines` is a map so that adding or
 * editing one line never overwrites a line added on another phone. Notes made
 * before this keep their single `amountPaisa`, shown as the line "first"
 * until that line is edited or deleted -- old data is never rewritten.
 */
export interface NoteLine {
  id: string;
  text: string;
  amount: number;
  date: string; // ISO
}

export interface Note {
  id: string;
  name: string;
  date: string; // ISO
  lines: NoteLine[];
  total: number;
}

interface StoredLine {
  text?: string;
  amountPaisa?: number;
  date?: string;
  deleted?: boolean;
}

interface StoredNote {
  text?: string;
  amountPaisa?: number;
  date?: string;
  deleted?: boolean;
  lines?: Record<string, StoredLine>;
}

const PREFIX = "note_";
const settingsCol = `shops/${SHOP_ID}/settings`;
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

function toNote(id: string, v: StoredNote): Note {
  const date = v.date ?? new Date().toISOString();
  const stored: Record<string, StoredLine> = { ...v.lines };
  if (v.amountPaisa && !stored["first"]) {
    stored["first"] = { text: "Amount", amountPaisa: v.amountPaisa, date };
  }
  const lines = Object.entries(stored)
    .filter(([, l]) => !l.deleted)
    .map(([lineId, l]) => ({
      id: lineId,
      text: l.text ?? "",
      amount: paisaToRupees(l.amountPaisa ?? 0),
      date: l.date ?? date,
    }))
    .sort((a, b) => +new Date(a.date) - +new Date(b.date));
  return {
    id,
    name: v.text ?? "",
    date,
    lines,
    total: lines.reduce((s, l) => s + l.amount, 0),
  };
}

function update(noteId: string, data: Record<string, unknown>) {
  const services = getFirebase();
  if (!services) return;
  updateDoc(doc(services.db, `${settingsCol}/${noteId}`), data).catch((err) =>
    console.error("[notes] update failed", err),
  );
}

const storedLine = (text: string, amount: number, date: string) => ({
  text,
  amountPaisa: rupeesToPaisa(amount),
  date,
});

export function useNotes() {
  const [notes, setNotes] = React.useState<Note[]>([]);
  const [ready, setReady] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | null = null;
    (async () => {
      const services = getFirebase();
      if (!services) {
        setReady(true);
        return;
      }
      try {
        await ensureSignedIn();
      } catch (err) {
        console.error("[notes] sign-in failed", err);
        setReady(true);
        return;
      }
      if (cancelled) return;
      // Fires straight away for local changes, including while offline.
      unsub = onSnapshot(
        collection(services.db, settingsCol),
        (snap) => {
          if (cancelled) return;
          setNotes(
            snap.docs
              .filter((d) => d.id.startsWith(PREFIX) && !(d.data() as StoredNote).deleted)
              .map((d) => toNote(d.id, d.data() as StoredNote))
              .sort((a, b) => +new Date(b.date) - +new Date(a.date)),
          );
          setReady(true);
        },
        (err) => {
          console.error("[notes] listener error", err);
          setReady(true);
        },
      );
    })();
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);

  /** Creates an empty note ledger and returns its id. */
  const addNote = React.useCallback((name: string) => {
    const services = getFirebase();
    if (!services) return null;
    const id = PREFIX + newId();
    setDoc(doc(services.db, `${settingsCol}/${id}`), {
      text: name,
      amountPaisa: 0,
      lines: {},
      date: new Date().toISOString(),
      deleted: false,
      createdAt: serverTimestamp(),
    }).catch((err) => console.error("[notes] add failed", err));
    return id;
  }, []);

  const renameNote = React.useCallback((id: string, name: string) => {
    update(id, { text: name });
  }, []);

  const removeNote = React.useCallback((id: string) => {
    update(id, { deleted: true });
  }, []);

  /** Adds a line, or replaces the one with `lineId`. */
  const saveLine = React.useCallback(
    (noteId: string, text: string, amount: number, lineId = newId(), date?: string) => {
      update(noteId, {
        [`lines.${lineId}`]: storedLine(text, amount, date ?? new Date().toISOString()),
      });
    },
    [],
  );

  const removeLine = React.useCallback((noteId: string, lineId: string) => {
    update(noteId, { [`lines.${lineId}`]: { deleted: true } });
  }, []);

  return { notes, ready, addNote, renameNote, removeNote, saveLine, removeLine };
}
