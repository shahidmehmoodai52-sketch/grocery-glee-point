export type DatePreset = "today" | "yesterday" | "this_week" | "last_week" | "this_month" | "last_month" | "this_year" | "all";

const fmt = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${da}`;
};

/** Calendar date (YYYY-MM-DD) in the device's own timezone. Use this, never
 *  `toISOString().slice(0, 10)`: that is the UTC date, which in Pakistan
 *  (UTC+5) is still YESTERDAY from midnight until 5 am — so a sale made
 *  after 12 am showed under today while its cash landed on the previous day. */
export function localDateStr(d: Date | string | number = new Date()): string {
  return fmt(d instanceof Date ? d : new Date(d));
}

/** created_at for an entry the user dated `ymd` (YYYY-MM-DD, shop-local).
 *  Lists, date filters and running balances order entries by created_at, so
 *  an entry made on the 20th but dated the 15th must carry a 15th timestamp
 *  or it lands among the 20th's entries. Keeps the time of day of `keep`
 *  (the row's existing created_at, when editing) or of now. Returns
 *  `keep ?? undefined` (i.e. "don't touch it") when the day is unchanged. */
export function timestampForDay(ymd: string | null | undefined, keep?: string | null): string | undefined {
  if (!ymd) return keep ?? undefined;
  const base = keep ? new Date(keep) : new Date();
  if (fmt(base) === ymd) return keep ?? undefined;
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return keep ?? undefined;
  const dt = new Date(base);
  dt.setFullYear(y, m - 1, d);
  return dt.toISOString();
}

/** Local time of day as "HH:mm", for <input type="time">. */
export function localTimeStr(d: Date | string | number = new Date()): string {
  const x = d instanceof Date ? d : new Date(d);
  return `${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`;
}

/** created_at for an entry the user dated `ymd` at `hhmm` (both shop-local).
 *  - Editing (`keep` = the row's created_at) with date and time unchanged →
 *    `keep`, so re-saving never reshuffles same-minute entries.
 *  - No time given → same as timestampForDay (keeps the time of day).
 *  - Otherwise that day at that time (seconds kept from `keep`, else 0). */
export function entryTimestamp(ymd: string | null | undefined, hhmm: string | null | undefined, keep?: string | null): string | undefined {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return timestampForDay(ymd, keep);
  const day = ymd || (keep ? fmt(new Date(keep)) : fmt(new Date()));
  if (keep && fmt(new Date(keep)) === day && localTimeStr(keep) === hhmm) return keep;
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  if (!y || !m || !d) return keep ?? undefined;
  const secs = keep ? new Date(keep).getSeconds() : 0;
  return new Date(y, m - 1, d, hh, mm, secs).toISOString();
}

/** Start / end of a local calendar day as a UTC instant, for timestamp
 *  range filters. A bare "2026-11-07T00:00:00" sent to Postgres is read as
 *  UTC midnight (5 am in Pakistan), which shifted every day's range. */
export function localDayStartIso(ymd: string): string {
  return new Date(`${ymd}T00:00:00`).toISOString();
}
export function localDayEndIso(ymd: string): string {
  return new Date(`${ymd}T23:59:59.999`).toISOString();
}

export function rangeFor(preset: DatePreset): { from: string; to: string } {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (preset === "all") return { from: "", to: "" };
  if (preset === "today") return { from: fmt(today), to: fmt(today) };
  if (preset === "yesterday") {
    const y = new Date(today); y.setDate(y.getDate() - 1);
    return { from: fmt(y), to: fmt(y) };
  }
  if (preset === "this_week") {
    const day = today.getDay(); // 0=Sun
    const diff = (day + 6) % 7; // Mon start
    const s = new Date(today); s.setDate(s.getDate() - diff);
    return { from: fmt(s), to: fmt(today) };
  }
  if (preset === "last_week") {
    const day = today.getDay();
    const diff = (day + 6) % 7;
    const s = new Date(today); s.setDate(s.getDate() - diff - 7);
    const e = new Date(s); e.setDate(e.getDate() + 6);
    return { from: fmt(s), to: fmt(e) };
  }
  if (preset === "this_month") {
    const s = new Date(today.getFullYear(), today.getMonth(), 1);
    return { from: fmt(s), to: fmt(today) };
  }
  if (preset === "last_month") {
    const s = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const e = new Date(today.getFullYear(), today.getMonth(), 0);
    return { from: fmt(s), to: fmt(e) };
  }
  if (preset === "this_year") {
    const s = new Date(today.getFullYear(), 0, 1);
    return { from: fmt(s), to: fmt(today) };
  }
  return { from: "", to: "" };
}

export const PRESETS: { key: DatePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "this_week", label: "This week" },
  { key: "last_week", label: "Last week" },
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "this_year", label: "This year" },
  { key: "all", label: "All" },
];
