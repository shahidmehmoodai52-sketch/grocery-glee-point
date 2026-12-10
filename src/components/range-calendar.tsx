import { useState } from "react";
import { useTranslation } from "react-i18next";
import { startOfDay } from "date-fns";

import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";

/** Date-range calendar where every pick starts fresh: the first click marks
 *  the start day, the second click sets the other end (either order) and only
 *  then reports the range. Click the same day twice for a single day.
 *
 *  react-day-picker's own range mode instead EDITS the range already shown —
 *  with a preset like "This month" (1–7 Nov) selected, clicking 3 Nov gave
 *  1–3 Nov and then clicking 5 Nov gave 1–5 Nov, so the start date "changed
 *  by itself"; clicking the start day again could clear the range.
 *
 *  The first click deliberately does NOT call onChange: on a big shop that
 *  reloaded the whole page's data for a one-day range in between the two
 *  clicks, and the second click could get lost while it did. */
export function RangeCalendar({
  from,
  to,
  onChange,
  numberOfMonths = 1,
  className,
}: {
  from?: Date;
  to?: Date;
  onChange: (from: Date, to: Date) => void;
  numberOfMonths?: number;
  className?: string;
}) {
  const { t } = useTranslation();
  // Start of a range the user is in the middle of picking. Reset whenever
  // the popover closes, because the calendar unmounts with it.
  const [anchor, setAnchor] = useState<Date | null>(null);

  return (
    <div>
      <Calendar
        mode="range"
        selected={anchor ? { from: anchor, to: anchor } : { from, to }}
        onSelect={(_range, day) => {
          if (!day) return;
          const picked = startOfDay(day);
          if (!anchor) {
            setAnchor(picked);
            return;
          }
          const [a, b] = picked < anchor ? [picked, anchor] : [anchor, picked];
          setAnchor(null);
          onChange(a, b);
        }}
        defaultMonth={from}
        numberOfMonths={numberOfMonths}
        className={cn("p-3 pointer-events-auto", className)}
      />
      <p className="border-t px-3 py-2 text-xs text-muted-foreground" aria-live="polite">
        {anchor
          ? t("range_calendar.pick_end", "Now pick the end date (same date again for one day)")
          : t("range_calendar.pick_start", "Pick the start date")}
      </p>
    </div>
  );
}
