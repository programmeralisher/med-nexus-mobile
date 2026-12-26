import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtDate, fmtMoney } from "@/lib/store";
import { useNotes, type Note, type NoteLine } from "@/lib/notes";
import { ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react";

/** "" means no amount; null means not a valid amount. */
const parseAmount = (v: string) => {
  const n = v.trim() === "" ? 0 : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** ISO date <-> the yyyy-mm-dd value of a date input, in local time. */
const toDay = (iso?: string) => {
  const d = iso ? new Date(iso) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fromDay = (day: string, previous?: string) => {
  // Unchanged day keeps the original time; today keeps the current time.
  if (previous && toDay(previous) === day) return previous;
  if (!day || day === toDay()) return new Date().toISOString();
  return new Date(`${day}T12:00:00`).toISOString();
};

/** A name/description, plus amount and date for ledger entries. */
function TextAmountForm({
  placeholder,
  submitLabel,
  initialText = "",
  initialAmount = "",
  initialDate,
  withAmount = true,
  onSubmit,
  onCancel,
}: {
  placeholder: string;
  submitLabel: string;
  initialText?: string;
  initialAmount?: string;
  initialDate?: string;
  withAmount?: boolean;
  onSubmit: (text: string, amount: number, date: string) => void;
  onCancel?: () => void;
}) {
  const [text, setText] = React.useState(initialText);
  const [amount, setAmount] = React.useState(initialAmount);
  const [day, setDay] = React.useState(() => toDay(initialDate));
  const [err, setErr] = React.useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const a = parseAmount(amount);
    if (!text.trim()) return setErr("Write a name first");
    if (a === null) return setErr("Enter a valid amount");
    onSubmit(text.trim(), a, fromDay(day, initialDate));
    setText("");
    setAmount("");
    setErr("");
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
      {withAmount && (
        <div className="grid grid-cols-2 gap-2">
          <Input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="Amount"
          />
          <Input
            type="date"
            aria-label="Date"
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" className="flex-1">
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      {err && <p className="text-sm text-destructive">{err}</p>}
    </form>
  );
}

function RowActions({ onEdit, onDelete }: { onEdit: () => void; onDelete: () => void }) {
  return (
    <div className="flex">
      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Edit" onClick={onEdit}>
        <Pencil className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8 text-muted-foreground hover:text-destructive"
        aria-label="Delete"
        onClick={onDelete}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}

const card = "rounded-2xl border border-border bg-card p-4";
const row =
  "grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 rounded-xl border border-border bg-card p-3";

export function NotesScreen({ onBack }: { onBack: () => void }) {
  const { notes, ready, addNote, renameNote, removeNote, saveLine, removeLine } = useNotes();
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [editId, setEditId] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const open = notes.find((n) => n.id === openId);
  const editing = open?.lines.find((l) => l.id === editId);

  const deleteNote = (n: Note) => {
    if (window.confirm(`Delete the note "${n.name}" and everything in it?`)) removeNote(n.id);
  };
  const deleteLine = (noteId: string, l: NoteLine) => {
    if (window.confirm(`Delete "${l.text}" (${fmtMoney(l.amount)})?`)) removeLine(noteId, l.id);
  };

  return (
    <div className="space-y-4">
      <Button
        variant="ghost"
        className="-ml-2 h-9"
        onClick={() => {
          setEditId(null);
          if (openId) setOpenId(null);
          else onBack();
        }}
      >
        <ArrowLeft className="h-4 w-4" /> Back
      </Button>

      {open ? (
        <>
          <h2 className="break-words text-lg font-black text-foreground">{open.name}</h2>
          <div className={card}>
            <TextAmountForm
              key={open.id}
              placeholder="Description, e.g. Given for rent"
              submitLabel="Add item"
              onSubmit={(t, a, date) => saveLine(open.id, t, a, undefined, date)}
            />
          </div>

          {editing && (
            <div className={card}>
              <p className="mb-2 text-sm font-bold text-foreground">Edit item</p>
              <TextAmountForm
                key={editing.id}
                placeholder="Description"
                submitLabel="Save"
                initialText={editing.text}
                initialAmount={String(editing.amount)}
                initialDate={editing.date}
                onCancel={() => setEditId(null)}
                onSubmit={(t, a, date) => {
                  saveLine(open.id, t, a, editing.id, date);
                  setEditId(null);
                }}
              />
            </div>
          )}

          <div className="overflow-x-auto rounded-2xl border border-border bg-card">
            <table className="w-full text-sm">
              <thead className="bg-secondary text-secondary-foreground">
                <tr>
                  <th className="px-2 py-2 text-left font-semibold">S.No</th>
                  <th className="px-2 py-2 text-left font-semibold">Item description</th>
                  <th className="px-2 py-2 text-right font-semibold">Amount</th>
                  <th className="px-2 py-2 text-left font-semibold">Date</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {open.lines.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-2 py-8 text-center text-muted-foreground">
                      No entries yet.
                    </td>
                  </tr>
                )}
                {open.lines.map((l, i) => (
                  <tr key={l.id} className="border-t border-border text-foreground">
                    <td className="px-2 py-2">{i + 1}</td>
                    <td className="break-words px-2 py-2">{l.text}</td>
                    <td className="px-2 py-2 text-right font-semibold">{fmtMoney(l.amount)}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-xs">{fmtDate(l.date)}</td>
                    <td className="px-1">
                      <RowActions
                        onEdit={() => setEditId(l.id)}
                        onDelete={() => deleteLine(open.id, l)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div
            className="sticky z-10 flex items-center justify-between rounded-2xl border border-border bg-card p-4 shadow-md"
            style={{ bottom: "calc(var(--bottom-nav-h, 4rem) + 0.5rem)" }}
          >
            <p className="text-sm font-bold text-foreground">Total amount</p>
            <p className="text-xl font-black text-foreground">{fmtMoney(open.total)}</p>
          </div>
        </>
      ) : (
        <>
          <div className={card}>
            <h2 className="text-base font-bold text-foreground">Additional notes</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Each note keeps its own amount. These are NOT counted in the shop's credit, recovery,
              reports or backup.
            </p>
            <div className="mt-3">
              {adding ? (
                <TextAmountForm
                  placeholder="Name this note"
                  submitLabel="Create ledger"
                  onCancel={() => setAdding(false)}
                  withAmount={false}
                  onSubmit={(t) => {
                    setOpenId(addNote(t));
                    setAdding(false);
                  }}
                />
              ) : (
                <Button className="w-full" onClick={() => setAdding(true)}>
                  <Plus className="h-4 w-4" /> Add new note
                </Button>
              )}
            </div>
          </div>

          {ready && notes.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              No notes yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {notes.map((n) =>
                editId === n.id ? (
                  <li key={n.id} className={card}>
                    <TextAmountForm
                      placeholder="Name this note"
                      submitLabel="Save"
                      initialText={n.name}
                      withAmount={false}
                      onCancel={() => setEditId(null)}
                      onSubmit={(t) => {
                        renameNote(n.id, t);
                        setEditId(null);
                      }}
                    />
                  </li>
                ) : (
                  <li key={n.id} className={row}>
                    <button className="min-w-0 text-left" onClick={() => setOpenId(n.id)}>
                      <p className="break-words text-sm font-bold text-foreground">{n.name}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {fmtDate(n.date)} · tap to open
                      </p>
                    </button>
                    <p className="text-sm font-black text-foreground">{fmtMoney(n.total)}</p>
                    <RowActions onEdit={() => setEditId(n.id)} onDelete={() => deleteNote(n)} />
                  </li>
                ),
              )}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
