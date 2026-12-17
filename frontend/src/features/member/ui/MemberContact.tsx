import { useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Send, Pencil, Plus, X, Loader2 } from "lucide-react";
import { tr } from "@/shared/i18n";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import { fetchMemberContact, saveMemberContact, type MemberContact } from "@/entities/member/contacts";
import {
  WEEK_DAYS, MAX_PRIME_SLOTS, PRIME_NOTE_MAX, dayShort, formatSlot, timeZoneLabel, TELEGRAM_RE, normalizeTelegram,
  type PrimeSlot,
} from "@/shared/lib/primeTime";

const inputCls = "px-2.5 py-2 bg-(--g-09090b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder-(--g-52525b) focus:outline-none focus:border-(--g-52525b)";
const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKENDS = [6, 7];

interface MemberContactInfoProps {
  memberId: string;
  memberName: string;
  /** The clan's time zone: prime time is entered and shown in it */
  serverTz: string;
  /** The player themselves, or the clan owner or an officer (the database checks it again) */
  canEdit: boolean;
  own: boolean;
}

/**
 * Prime time, note and Telegram under the profile name. Only members of the same clan get them
 * (member_contacts); with nothing set, the player and the staff see a link to fill them in.
 */
export function MemberContactInfo({ memberId, memberName, serverTz, canEdit, own }: MemberContactInfoProps) {
  const { data: contact, isLoading } = useQuery({
    queryKey: ["memberContact", memberId],
    queryFn: () => fetchMemberContact(memberId),
    staleTime: 60_000,
  });
  const [editing, setEditing] = useState(false);
  if (isLoading) return null;

  const slots = contact?.prime_time ?? [];
  const empty = !contact || (slots.length === 0 && !contact.prime_note && !contact.telegram);
  if (empty && !canEdit) return null;
  const tz = timeZoneLabel(serverTz);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11px]">
      {slots.length > 0 && (
        <span className="inline-flex items-center gap-1 text-(--g-d4d4d8)" title={tr("Prime time, clan time ({tz})", { tz })}>
          <Clock className="w-3 h-3 text-(--g-71717a) shrink-0" />
          <span>{slots.map(formatSlot).join(" · ")} <span className="text-(--g-52525b)">{tz}</span></span>
        </span>
      )}
      {contact?.prime_note && <span className="text-(--g-a1a1aa) italic break-words">{contact.prime_note}</span>}
      {contact?.telegram && (
        <a
          href={`https://t.me/${encodeURIComponent(contact.telegram)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 transition"
          title={tr("Write in Telegram")}
        >
          <Send className="w-3 h-3" />@{contact.telegram}
        </a>
      )}
      {canEdit && (
        <button onClick={() => setEditing(true)} className="text-(--g-71717a) hover:text-(--g-fafafa) inline-flex items-center gap-1 transition">
          {empty
            ? <><Clock className="w-3 h-3" />{tr("Add prime time and Telegram")}</>
            : <><Pencil className="w-3 h-3" />{tr("Edit prime time")}</>}
        </button>
      )}
      {editing && (
        <PrimeTimeModal memberId={memberId} memberName={memberName} own={own} tz={tz} initial={contact ?? null} onClose={() => setEditing(false)} />
      )}
    </div>
  );
}

function PrimeTimeModal({ memberId, memberName, own, tz, initial, onClose }: {
  memberId: string;
  memberName: string;
  own: boolean;
  tz: string;
  initial: MemberContact | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [slots, setSlots] = useState<PrimeSlot[]>(() =>
    initial?.prime_time.length
      ? initial.prime_time.map((s) => ({ days: [...s.days], from: s.from, to: s.to }))
      : [{ days: [], from: "19:00", to: "23:00" }]);
  const [note, setNote] = useState(initial?.prime_note ?? "");
  const [telegram, setTelegram] = useState(initial?.telegram ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscapeKey(onClose);

  const update = (i: number, patch: Partial<PrimeSlot>) =>
    setSlots((prev) => prev.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const toggleDay = (i: number, day: number) =>
    setSlots((prev) => prev.map((s, j) => (j !== i ? s : {
      ...s,
      days: s.days.includes(day) ? s.days.filter((d) => d !== day) : [...s.days, day].sort((a, b) => a - b),
    })));

  const save = async () => {
    setError(null);
    // A range with no day chosen is simply left out
    const filled = slots.filter((s) => s.days.length > 0);
    if (filled.some((s) => !s.from || !s.to)) { setError(tr("Enter the start and end time.")); return; }
    if (filled.some((s) => s.from === s.to)) { setError(tr("The start and end time are the same")); return; }
    const tg = normalizeTelegram(telegram);
    if (tg && !TELEGRAM_RE.test(tg)) { setError(tr("Invalid Telegram username")); return; }
    setSaving(true);
    try {
      await saveMemberContact(memberId, { prime_time: filled, prime_note: note.trim(), telegram: tg });
      await queryClient.invalidateQueries({ queryKey: ["memberContact", memberId] });
      onClose();
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  const presetCls = "text-[11px] text-(--g-71717a) hover:text-(--g-fafafa) transition";

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" onClick={onClose}>
      <div role="dialog" aria-label={own ? tr("My prime time") : tr("Prime time: {name}", { name: memberName })}
        className="w-full max-w-lg max-h-[92vh] overflow-y-auto bg-(--g-0c0c0e) border border-(--g-27272a) rounded-xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-(--g-fafafa)">{own ? tr("My prime time") : tr("Prime time")}</h3>
            <p className="text-xs text-(--g-71717a)">{memberName}</p>
          </div>
          <button onClick={onClose} className="text-(--g-52525b) hover:text-(--g-fafafa)" aria-label={tr("Close")}><X className="w-4 h-4" /></button>
        </div>

        <div>
          <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider mb-1">{tr("When I play · clan time ({tz})", { tz })}</p>
          <div className="space-y-2">
            {slots.map((slot, i) => (
              <div key={i} className="rounded-lg border border-(--g-27272a) bg-(--g-09090b)/60 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-1">
                  {WEEK_DAYS.map((day) => {
                    const on = slot.days.includes(day);
                    return (
                      <button key={day} type="button" aria-pressed={on} onClick={() => toggleDay(i, day)}
                        className={`w-9 py-1.5 rounded-md text-xs font-medium border transition ${on
                          ? "bg-(--g-fafafa) text-(--g-09090b) border-(--g-fafafa)"
                          : `bg-(--g-09090b) border-(--g-27272a) hover:text-(--g-fafafa) ${day >= 6 ? "text-[#f87171]/80" : "text-(--g-a1a1aa)"}`}`}>
                        {dayShort(day)}
                      </button>
                    );
                  })}
                  {slots.length > 1 && (
                    <button type="button" onClick={() => setSlots((prev) => prev.filter((_, j) => j !== i))} title={tr("Remove this time")}
                      aria-label={tr("Remove this time")} className="ml-auto p-1.5 text-(--g-52525b) hover:text-[#f87171] transition">
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <label className="flex items-center gap-1.5 text-xs text-(--g-a1a1aa)">
                    {tr("from")}
                    <input type="time" step={300} value={slot.from} onChange={(e) => update(i, { from: e.target.value })} className={`${inputCls} py-1.5`} />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-(--g-a1a1aa)">
                    {tr("until")}
                    <input type="time" step={300} value={slot.to} onChange={(e) => update(i, { to: e.target.value })} className={`${inputCls} py-1.5`} />
                  </label>
                  {slot.from && slot.to && slot.to < slot.from && <span className="text-[11px] text-(--g-52525b)">{tr("past midnight")}</span>}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <button type="button" className={presetCls} onClick={() => update(i, { days: WEEKDAYS })}>{tr("Weekdays")}</button>
                  <button type="button" className={presetCls} onClick={() => update(i, { days: WEEKENDS })}>{tr("Weekends")}</button>
                  <button type="button" className={presetCls} onClick={() => update(i, { days: [...WEEK_DAYS] })}>{tr("Every day")}</button>
                </div>
              </div>
            ))}
            {slots.length < MAX_PRIME_SLOTS && (
              <button type="button" onClick={() => setSlots((prev) => [...prev, { days: [], from: "12:00", to: "18:00" }])}
                className="inline-flex items-center gap-1 text-xs text-(--g-a1a1aa) hover:text-(--g-fafafa) transition">
                <Plus className="w-3.5 h-3.5" />{tr("Add other days or hours")}
              </button>
            )}
          </div>
        </div>

        <label className="block">
          <span className="block text-[11px] text-(--g-71717a) uppercase tracking-wider mb-1">{tr("Note")}</span>
          <input type="text" value={note} maxLength={PRIME_NOTE_MAX} onChange={(e) => setNote(e.target.value)}
            placeholder={tr("For example: on weekdays after 21:00, all day at weekends")} className={`${inputCls} w-full`} />
        </label>

        <label className="block">
          <span className="block text-[11px] text-(--g-71717a) uppercase tracking-wider mb-1">Telegram</span>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-(--g-52525b)">@</span>
            <input type="text" value={telegram} onChange={(e) => setTelegram(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false}
              placeholder="username" className={`${inputCls} w-full pl-7`} />
          </div>
        </label>

        <p className="text-[11px] text-(--g-52525b)">{tr("Only members of your clan see the prime time and Telegram. Days with nothing chosen are not saved.")}</p>
        {error && <p className="text-xs text-red-400">{error}</p>}

        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-2 rounded-lg text-sm text-(--g-a1a1aa) hover:text-(--g-fafafa) transition">{tr("Cancel")}</button>
          <button onClick={save} disabled={saving}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition disabled:opacity-50">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : tr("Save")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
