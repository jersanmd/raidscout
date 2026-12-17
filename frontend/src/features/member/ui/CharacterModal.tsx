import { useState } from "react";
import { createPortal } from "react-dom";
import { Plus, X, Loader2, ChevronDown } from "lucide-react";
import { tr } from "@/shared/i18n";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import { setMemberCharacter } from "@/entities";
import { PROFESSIONS, RACES, classLabel, raceLabel, MAX_LEVEL, MAX_SUBCLASSES, type Subclass } from "@/shared/lib/l2Classes";
import { ClassEmblem } from "./CharacterBadges";

export interface EditableCharacter {
  id: string;
  name: string;
  class: string | null;
  level: number | null;
  subclasses: Subclass[] | null;
}

const inputCls = "px-2.5 py-2 bg-(--g-09090b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b)";

/**
 * The profession: a button that opens the 2nd professions by race, each with its sign. A stored
 * class that is not among them (an older entry) still shows on the button until it is changed.
 */
function ClassPicker({ value, onChange, label, open, onToggle }: {
  value: string; onChange: (v: string) => void; label: string; open: boolean; onToggle: () => void;
}) {
  return (
    <div className="flex-1 min-w-0">
      <button type="button" aria-label={label} aria-expanded={open} onClick={onToggle}
        className={`${inputCls} w-full flex items-center gap-2 text-left`}>
        {value ? <ClassEmblem name={value} size="sm" /> : null}
        <span className={`flex-1 truncate ${value ? "" : "text-(--g-71717a)"}`}>{value ? classLabel(value) : tr("— choose —")}</span>
        <ChevronDown className={`w-4 h-4 text-(--g-71717a) transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div role="listbox" className="mt-1 p-2 bg-(--g-09090b) border border-(--g-27272a) rounded-lg max-h-72 overflow-y-auto space-y-2">
          {RACES.map(r => (
            <div key={r.id}>
              <p className="text-[10px] text-(--g-52525b) uppercase tracking-wider px-1 mb-0.5">{raceLabel(r.id)}</p>
              <div className="grid grid-cols-2 gap-0.5">
                {PROFESSIONS.filter(c => c.race === r.id).map(c => (
                  <button key={c.name} type="button" role="option" aria-selected={c.name === value}
                    onClick={() => onChange(c.name)}
                    className={`flex items-center gap-2 px-1.5 py-1 rounded-md text-left text-xs transition ${c.name === value ? "bg-(--g-27272a) text-(--g-fafafa)" : "text-(--g-d4d4d8) hover:bg-(--g-18181b)"}`}>
                    <ClassEmblem name={c.name} size="sm" />
                    <span className="truncate">{classLabel(c.name)}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LevelInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <input aria-label={label} type="number" inputMode="numeric" min={1} max={MAX_LEVEL} placeholder={tr("Lvl")}
      value={value} onChange={e => onChange(e.target.value.replace(/\D/g, "").slice(0, 2))}
      className={`${inputCls} w-20 text-center tabular-nums`} />
  );
}

/**
 * The character's class and level, and up to 3 subclasses with theirs.
 * `own`: the player edits their own character (the title says so).
 */
export function CharacterModal({ member, serverId, own, onClose, onSaved }: {
  member: EditableCharacter;
  serverId: string;
  own?: boolean;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [cls, setCls] = useState(member.class ?? "");
  const [level, setLevel] = useState(member.level != null ? String(member.level) : "");
  const [subs, setSubs] = useState<{ class: string; level: string }[]>(
    (member.subclasses ?? []).filter(s => s.class).map(s => ({ class: s.class, level: s.level != null ? String(s.level) : "" })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Which profession list is open: the main class or subclass row i; one at a time
  const [picking, setPicking] = useState<"main" | number | null>(null);
  const toggle = (k: "main" | number) => setPicking(p => (p === k ? null : k));
  useEscapeKey(onClose);

  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  const bad = (v: string) => v.trim() !== "" && (Number(v) < 1 || Number(v) > MAX_LEVEL);

  const save = async () => {
    setError(null);
    if (bad(level) || subs.some(s => bad(s.level))) { setError(tr("Level must be from 1 to 99.")); return; }
    if (subs.some(s => !s.class && s.level)) { setError(tr("Choose the subclass's class or remove the row.")); return; }
    setSaving(true);
    try {
      await setMemberCharacter(member.id, cls || null, num(level),
        subs.filter(s => s.class).map(s => ({ class: s.class, level: num(s.level) })),
        { serverId, memberName: member.name });
      onSaved?.();
      onClose();
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" onClick={onClose}>
      <div role="dialog" aria-label={own ? tr("My character") : tr("Character: {name}", { name: member.name })}
        className="w-full max-w-lg max-h-[92vh] overflow-y-auto bg-(--g-0c0c0e) border border-(--g-27272a) rounded-xl p-5 space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-(--g-fafafa)">{own ? tr("My character") : tr("Character")}</h3>
            <p className="text-xs text-(--g-71717a)">{member.name}</p>
          </div>
          <button onClick={onClose} className="text-(--g-52525b) hover:text-(--g-fafafa)" aria-label={tr("Close")}><X className="w-4 h-4" /></button>
        </div>

        <div>
          <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider mb-1">{tr("Main class")}</p>
          <div className="flex items-start gap-2">
            <ClassPicker value={cls} label={tr("Main class")} open={picking === "main"} onToggle={() => toggle("main")}
              onChange={v => { setCls(v); setPicking(null); }} />
            <LevelInput value={level} onChange={setLevel} label={tr("Main class level")} />
          </div>
        </div>

        <div>
          <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider mb-1">{tr("Subclasses (if any)")}</p>
          <div className="space-y-2">
            {subs.map((s, i) => (
              <div key={i} className="flex items-start gap-2">
                <ClassPicker value={s.class} label={tr("Subclass {n}", { n: i + 1 })} open={picking === i} onToggle={() => toggle(i)}
                  onChange={v => { setSubs(prev => prev.map((x, j) => j === i ? { ...x, class: v } : x)); setPicking(null); }} />
                <LevelInput value={s.level} label={tr("Subclass {n} level", { n: i + 1 })}
                  onChange={v => setSubs(prev => prev.map((x, j) => j === i ? { ...x, level: v } : x))} />
                <button onClick={() => { setSubs(prev => prev.filter((_, j) => j !== i)); setPicking(null); }} title={tr("Remove subclass")}
                  className="p-2 text-(--g-52525b) hover:text-[#f87171] transition"><X className="w-4 h-4" /></button>
              </div>
            ))}
            {subs.length < MAX_SUBCLASSES && (
              <button onClick={() => { setSubs(prev => [...prev, { class: "", level: "" }]); setPicking(subs.length); }}
                className="inline-flex items-center gap-1 text-xs text-(--g-a1a1aa) hover:text-(--g-fafafa) transition">
                <Plus className="w-3.5 h-3.5" />{tr("Add subclass")}
              </button>
            )}
          </div>
        </div>

        <p className="text-[11px] text-(--g-52525b)">{tr("The clan leader and officers see this when they put together the constant parties.")}</p>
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
