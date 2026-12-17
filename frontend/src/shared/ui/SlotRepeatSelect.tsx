import { formSlotDates, type FormSlot } from "@/shared/lib/scheduleRepeat";
import { tr, LOCALE } from "@/shared/i18n";

interface Props {
  slot: FormSlot;
  /** Time zone the form shows times in */
  tz?: string;
  onChange: (slot: FormSlot) => void;
  className?: string;
}

/**
 * How often a schedule slot runs: every week, or every other week starting from one of the next
 * two dates (for bosses and sieges that alternate weeks).
 */
export function SlotRepeatSelect({ slot, tz, onChange, className }: Props) {
  const every = Math.max(1, Math.round(Number(slot.every_weeks) || 1));
  const value = every > 1 ? `2:${(slot.first_week ?? 0) % 2}` : "1:0";
  const dates = formSlotDates(slot, tz, 2);
  const fmt = (d: Date) => d.toLocaleDateString(LOCALE, { timeZone: tz, day: "numeric", month: "short" });

  return (
    <select
      aria-label={tr("Repeat")}
      value={value}
      onChange={e => {
        const [n, k] = e.target.value.split(":").map(Number);
        onChange(n > 1 ? { ...slot, every_weeks: n, first_week: k } : { day: slot.day, time: slot.time });
      }}
      className={className}
    >
      <option value="1:0">{tr("Every week")}</option>
      <option value="2:0">{tr("Every 2 weeks, next {date}", { date: fmt(dates[0]) })}</option>
      <option value="2:1">{tr("Every 2 weeks, next {date}", { date: fmt(dates[1]) })}</option>
    </select>
  );
}
