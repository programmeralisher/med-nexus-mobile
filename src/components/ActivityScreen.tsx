import * as React from "react";
import { Button } from "@/components/ui/button";
import { ACTIVITY_LIMIT, useActivity, type ActivityRow } from "@/lib/activity";
import { ArrowLeft, Smartphone } from "lucide-react";

type Period = "today" | "week" | "month" | "year" | "date";
const PERIODS: { id: Period; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
  { id: "date", label: "Pick date" },
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const FIRST_YEAR = 2025;

/** A chosen year, month (1-12, or 0 for all) and day (or 0 for all). */
interface Picked {
  year: number;
  month: number;
  day: number;
}

/** 1:20 pm Mon 5-10-26 */
function fmtStamp(iso: string) {
  const d = new Date(iso);
  const time = d
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })
    .toLowerCase();
  const day = d.toLocaleDateString("en-GB", { weekday: "short" });
  return `${time} ${day} ${d.getDate()}-${d.getMonth() + 1}-${String(d.getFullYear()).slice(2)}`;
}

/** Start and end of the chosen period, in this phone's time. */
function rangeOf(p: Period, picked: Picked): [number, number | null] {
  const now = new Date();
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  if (p === "today") return [new Date(y, m, d).getTime(), null];
  if (p === "week") return [new Date(y, m, d - 6).getTime(), null];
  if (p === "month") return [new Date(y, m, 1).getTime(), null];
  if (p === "year") return [new Date(y, 0, 1).getTime(), null];
  const { year, month, day } = picked;
  if (!month) return [new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime()];
  if (!day) return [new Date(year, month - 1, 1).getTime(), new Date(year, month, 1).getTime()];
  return [new Date(year, month - 1, day).getTime(), new Date(year, month - 1, day + 1).getTime()];
}

export function ActivityScreen({ onBack }: { onBack: () => void }) {
  const [period, setPeriod] = React.useState<Period>("today");
  const [picked, setPicked] = React.useState<Picked>(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  });
  const [from, to] = rangeOf(period, picked);
  const { devices, rows, ready, savedOnly, error } = useActivity(from, to);
  const [deviceFilter, setDeviceFilter] = React.useState("all");

  const nameOf = (r: ActivityRow) => {
    if (r.deviceUid) {
      const live = devices.find((d) => d.uid === r.deviceUid);
      if (live && live.name !== "Unnamed device") return live.name;
      if (r.deviceName) return r.deviceName;
      return `Device ${r.deviceUid.slice(0, 6)}…`;
    }
    return r.deviceName ?? "Unknown device (before tracking)";
  };

  const shown = rows.filter((r) => deviceFilter === "all" || r.deviceUid === deviceFilter);
  const loading = !ready || (savedOnly && rows.length === 0 && navigator.onLine);
  const years = Array.from(
    { length: new Date().getFullYear() - FIRST_YEAR + 1 },
    (_, i) => new Date().getFullYear() - i,
  );
  const daysInMonth = picked.month ? new Date(picked.year, picked.month, 0).getDate() : 0;
  /** Change year or month, keeping the day only if that month has it. */
  const pick = (next: Picked) => {
    const last = next.month ? new Date(next.year, next.month, 0).getDate() : 0;
    setPicked({ ...next, day: Math.min(next.day, last) });
  };
  const select =
    "h-10 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground";

  const chip = (on: boolean) =>
    "inline-flex h-8 items-center rounded-full px-3 text-sm font-medium transition-colors " +
    (on
      ? "bg-primary text-primary-foreground"
      : "border border-border bg-card text-foreground hover:bg-accent");

  return (
    <div className="space-y-4">
      <Button variant="ghost" className="-ml-2 h-9" onClick={onBack}>
        <ArrowLeft className="h-4 w-4" /> Back
      </Button>

      {error && (
        <p className="break-words rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          {error}
        </p>
      )}

      <div className="space-y-2 rounded-2xl border border-border bg-card p-4">
        <h2 className="text-base font-bold text-foreground">Devices</h2>
        <p className="text-xs text-muted-foreground">
          Phones allowed to use this app. Add or remove one in Firebase → allowedDevices.
        </p>
        {ready && devices.length === 0 && (
          <p className="text-sm text-muted-foreground">No devices found.</p>
        )}
        <ul className="space-y-2">
          {devices.map((d) => (
            <li key={d.uid} className="flex items-start gap-3 rounded-xl border border-border p-3">
              <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <p className="break-words text-sm font-semibold text-foreground">
                  {d.name}
                  {d.isThisDevice && (
                    <span className="ml-2 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
                      This phone
                    </span>
                  )}
                </p>
                <p className="break-all font-mono text-[11px] text-muted-foreground">{d.uid}</p>
                <p className="text-xs text-muted-foreground">
                  Last active: {d.lastActive ? fmtStamp(d.lastActive) : "not seen yet"}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <h2 className="text-base font-bold text-foreground">Recent activity</h2>
        <div className="flex flex-wrap gap-2">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={chip(period === p.id)}
              onClick={() => setPeriod(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        {period === "date" && (
          <div className="grid grid-cols-3 gap-2">
            <label className="space-y-1 text-xs text-muted-foreground">
              Year
              <select
                className={select}
                value={picked.year}
                onChange={(e) => pick({ ...picked, year: Number(e.target.value) })}
              >
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">
              Month
              <select
                className={select}
                value={picked.month}
                onChange={(e) => pick({ ...picked, month: Number(e.target.value) })}
              >
                <option value={0}>All months</option>
                {MONTHS.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">
              Day
              <select
                className={select}
                value={picked.day}
                disabled={!picked.month}
                onChange={(e) => pick({ ...picked, day: Number(e.target.value) })}
              >
                <option value={0}>All days</option>
                {Array.from({ length: daysInMonth }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <select
          value={deviceFilter}
          onChange={(e) => setDeviceFilter(e.target.value)}
          className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
        >
          <option value="all">All devices</option>
          {devices.map((d) => (
            <option key={d.uid} value={d.uid}>
              {d.name}
            </option>
          ))}
          {deviceFilter !== "all" && !devices.some((d) => d.uid === deviceFilter) && (
            <option value={deviceFilter}>Removed device</option>
          )}
        </select>
        <p className="text-xs text-muted-foreground">
          {loading
            ? "Loading..."
            : `${shown.length} ${shown.length === 1 ? "activity" : "activities"}`}
          {period === "date" &&
            picked.day > 0 &&
            ` on ${String(picked.day).padStart(2, "0")}/${String(picked.month).padStart(2, "0")}/${picked.year}`}
        </p>
        {ready && rows.length === ACTIVITY_LIMIT && (
          <p className="text-xs text-muted-foreground">
            Only the newest {ACTIVITY_LIMIT} are shown. Pick a month or a day to see older ones.
          </p>
        )}
        {ready && savedOnly && !navigator.onLine && (
          <p className="text-xs text-muted-foreground">
            Offline: showing only what is saved on this phone.
          </p>
        )}

        {!loading && shown.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            No activity in this period.
          </p>
        ) : (
          <ol className="space-y-2">
            {shown.map((r, i) => (
              <li key={r.id} className="rounded-xl border border-border p-3">
                <p className="break-words text-sm text-foreground">
                  <span className="mr-1 text-muted-foreground">{i + 1}.</span>
                  {r.text}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {fmtStamp(r.at)} · Device: {nameOf(r)}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
