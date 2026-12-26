import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtDateTime, fmtMoney } from "@/lib/store";
import { useNotes, type Note, type NoteLine } from "@/lib/notes";
import { ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react";

/** "" means no amount; null means not a valid amount. */
const parseAmount = (v: string) => {
  const n = v.trim() === "" ? 0 : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** A name/description plus amount, used to add and to edit. */
function TextAmountForm({
  placeholder,
  submitLabel,
  initialText = "",
  initialAmount = "",
  withAmount = true,
  onSubmit,
  onCancel,
}: {
  placeholder: string;
  submitLabel: string;
  initialText?: string;
  initialAmount?: string;
  withAmount?: boolean;
  onSubmit: (text: string, amount: number) => void;
  onCancel?: () => void;
}) {
  const [text, setText] = React.useState(initialText);
  const [amount, setAmount] = React.useState(initialAmount);
  const [err, setErr] = React.useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const a = parseAmount(amount);
    if (!text.trim()) return setErr("Write a name first");
    if (a === null) return setErr("Enter a valid amount");
    onSubmit(text.trim(), a);
    setText("");
    setAmount("");
    setErr("");
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
      {withAmount && (
        <Input
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="Amount (optional)"
        />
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
          <div className={card}>
            <h2 className="break-words text-base font-bold text-foreground">{open.name}</h2>
            <p className="text-2xl font-black text-foreground">{fmtMoney(open.total)}</p>
          </div>
          <div className={card}>
            <TextAmountForm
              key={open.id}
              placeholder="Description, e.g. Given for rent"
              submitLabel="Add amount"
              onSubmit={(t, a) => saveLine(open.id, t, a)}
            />
          </div>
          <ul className="space-y-2">
            {open.lines.map((l) =>
              editId === l.id ? (
                <li key={l.id} className={card}>
                  <TextAmountForm
                    placeholder="Description"
                    submitLabel="Save"
                    initialText={l.text}
                    initialAmount={String(l.amount)}
                    onCancel={() => setEditId(null)}
                    onSubmit={(t, a) => {
                      saveLine(open.id, t, a, l.id, l.date);
                      setEditId(null);
                    }}
                  />
                </li>
              ) : (
                <li key={l.id} className={row}>
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium text-foreground">{l.text}</p>
                    <p className="text-[11px] text-muted-foreground">{fmtDateTime(l.date)}</p>
                  </div>
                  <p className="text-sm font-black text-foreground">{fmtMoney(l.amount)}</p>
                  <RowActions
                    onEdit={() => setEditId(l.id)}
                    onDelete={() => deleteLine(open.id, l)}
                  />
                </li>
              ),
            )}
          </ul>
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
                  submitLabel="Save note"
                  onCancel={() => setAdding(false)}
                  onSubmit={(t, a) => {
                    addNote(t, a);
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
                        {fmtDateTime(n.date)} · tap to open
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
