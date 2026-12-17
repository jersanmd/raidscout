import { useState } from "react";
import { Loader2, Plus, Save, X, Image } from "lucide-react";
import { type ScheduleSlot } from "@/shared/lib/scheduleTimezone";
import { slotFromForm, slotToForm, firstFormSlot } from "@/shared/lib/scheduleRepeat";
import { SlotRepeatSelect } from "@/shared/ui/SlotRepeatSelect";
import { toUtcTime } from "@/shared/lib/activityCalculator";
import { updateBossTemplate, uploadBossImage, updateCustomBoss } from "@/entities";
import { useUserTimezone } from "@/shared/hooks/useUserTimezone";

import { tr, trj } from "@/shared/i18n";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => tr(d));
const BOSS_CATEGORIES = ["World Boss", "Dungeon Boss", "Raid Boss", "Field Boss", "Event Boss"];
const BOSS_TAGS = ["world", "field", "dungeon", "raid", "pvp", "weekly", "daily", "elite", "mini", "guild", "solo", "party"];

interface BossData {
  id: string;
  name: string;
  spawn_type: string;
  respawn_hours?: number | null;
  schedule?: any;
  is_recurring?: boolean;
  points: number;
  category?: string | null;
  tags?: string[];
  image_url?: string | null;
}

interface Props {
  boss: BossData;
  gameSlug: string;
  serverId?: string;
  onSaved: () => void;
  onCancel: () => void;
}

export function EditBossForm({ boss, gameSlug, serverId, onSaved, onCancel }: Props) {
  const isServerMode = !!serverId;
  const { timezone: userTz } = useUserTimezone();
  const tz = userTz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [name, setName] = useState(boss.name);
  const [spawnType, setSpawnType] = useState(boss.spawn_type);
  const [respawnHours, setRespawnHours] = useState<number | null>(boss.respawn_hours ?? null);
  const [points, setPoints] = useState(boss.points);
  const [category, setCategory] = useState(boss.category || "");
  const [tags, setTags] = useState<string[]>(boss.tags ?? []);
  // Convert stored UTC schedule → local for display in the form
  const [schedule, setSchedule] = useState<any>(() => {
    if (boss.schedule && Array.isArray(boss.schedule)) {
      return boss.schedule.map((s: ScheduleSlot) => slotToForm(s, tz));
    }
    return boss.schedule ?? null;
  });

  // Parse start date/time for fixed_hours (convert UTC → local)
  const parsedTime = typeof boss.schedule === "object" && boss.schedule?.time
    ? boss.schedule.time
    : typeof boss.schedule === "object" && boss.schedule?.utc_start
      ? new Date(boss.schedule.utc_start).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false })
      : "00:00";
  const parsedDate = typeof boss.schedule === "object" && boss.schedule?.start_date
    ? boss.schedule.start_date
    : typeof boss.schedule === "object" && boss.schedule?.utc_start
      ? new Date(boss.schedule.utc_start).toLocaleDateString("en-CA", { timeZone: tz })
      : new Date().toLocaleDateString("en-CA", { timeZone: tz });

  const [startHours, setStartHours] = useState(parsedTime.split(":")[0]);
  const [startMinutes, setStartMinutes] = useState(parsedTime.split(":")[1]);
  const [startDate, setStartDate] = useState(parsedDate);
  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: tz });
  const isToday = startDate === todayStr;
  const nowHour = parseInt(new Date().toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }));
  const nowMin = parseInt(new Date().toLocaleTimeString("en-GB", { timeZone: tz, minute: "2-digit", hour12: false }));
  const [imageUrl, setImageUrl] = useState<string | null>(boss.image_url ?? null);
  const [saving, setSaving] = useState(false);
  const [respawnError, setRespawnError] = useState<string | null>(null);

  const handleSave = async () => {
    if (spawnType === "fixed_hours" && !(Number(respawnHours) > 0)) { setRespawnError(tr("Set a respawn time longer than 0.")); return; }
    setSaving(true);
    try {
      let processedSchedule = schedule;
      if (spawnType === "fixed_schedule" && Array.isArray(schedule) && schedule.length > 0) {
        processedSchedule = schedule.map((s: ScheduleSlot) => slotFromForm(s, tz));
      } else if (spawnType === "fixed_hours") {
        processedSchedule = {
          time: `${String(startHours).padStart(2, "0")}:${String(startMinutes).padStart(2, "0")}`,
          start_date: startDate,
          utc_start: toUtcTime(startDate, `${String(startHours).padStart(2, "0")}:${String(startMinutes).padStart(2, "0")}`, tz),
        };
      }

      if (isServerMode) {
        // bosses table: uses boss_points, image_url
        const serverPayload: Record<string, any> = {
          name: name.trim(),
          spawn_type: spawnType,
          respawn_hours: respawnHours,
          schedule: processedSchedule ?? null,
          is_recurring: true,
          boss_points: isNaN(Number(points)) ? 1 : Number(points),
          category: category || null,
          tags,
        };
        if (imageUrl !== null) serverPayload.image_url = imageUrl;
        await updateCustomBoss(boss.id, serverPayload, serverId);
      } else {
        // boss_templates table: uses points, no image_url
        const templatePayload: Record<string, any> = {
          name: name.trim(),
          spawn_type: spawnType,
          respawn_hours: respawnHours,
          schedule: processedSchedule ?? null,
          is_recurring: true,
          points: isNaN(Number(points)) ? 1 : Number(points),
          category: category || null,
          tags,
        };
        await updateBossTemplate(boss.id, templatePayload);
      }
      onSaved();
    } catch (err: any) {
      console.error("Boss update failed:", err?.message || err?.code || err);
    } finally {
      setSaving(false);
    }
  };

  const handleImageUpload = async (file: File) => {
    try {
      const url = await uploadBossImage(gameSlug, name || "boss", file);
      setImageUrl(url);
    } catch { /* ignore */ }
  };

  return (
    <div className="border-t border-(--g-27272a) px-3 py-3 space-y-2 bg-(--g-18181b)">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-(--g-fafafa)">{trj("Edit: {name}", { name: boss.name })}</span>
        <button onClick={onCancel} className="text-(--g-71717a) hover:text-(--g-fafafa)"><X className="w-3 h-3" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-xs text-(--g-71717a) mb-0.5">{tr("Name")}</label>
          <input value={name} onChange={e => setName(e.target.value)} className="w-full px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)" />
        </div>
        <div>
          <label className="block text-xs text-(--g-71717a) mb-0.5">{tr("Spawn Type")}</label>
          <select value={spawnType} onChange={e => {
            const v = e.target.value;
            setSpawnType(v);
            if (v === "fixed_schedule" && !(Array.isArray(schedule) && schedule.length > 0)) setSchedule([firstFormSlot(startDate, `${String(startHours).padStart(2, "0")}:${String(startMinutes).padStart(2, "0")}`)]);
          }} className="w-full px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)">
            <option value="fixed_hours">{tr("Fixed Hours")}</option>
            <option value="fixed_schedule">{tr("Fixed Schedule")}</option>
          </select>
          {spawnType === "fixed_hours" && <p className="mt-1 text-[11px] text-(--g-71717a)">{tr("Interval: N hours after the previous time. For the same day and time every week or every 2 weeks, choose «Fixed Schedule».")}</p>}
        </div>
        {spawnType === "fixed_hours" && (
          <>
          <div>
            <label className="block text-xs text-(--g-71717a) mb-0.5">{tr("Start Date")}</label>
            <input type="date" min={todayStr} value={startDate} onChange={e => setStartDate(e.target.value)} className="w-full px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b) [color-scheme:dark]" />
          </div>
          <div>
            <label className="block text-xs text-(--g-71717a) mb-0.5">{tr("Start Time")}{" "}<span className="text-(--g-52525b) ml-1">{tr("(your local time — saved as UTC)")}</span></label>
            <div className="flex items-center gap-1">
              <select value={startHours} onChange={e => setStartHours(e.target.value)} className="w-20 px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)">
                {Array.from({ length: 24 }, (_, i) => i)
                  .filter(h => !isToday || h >= nowHour)
                  .map(h => <option key={h} value={h}>{trj("{padStart}h", { padStart: String(h).padStart(2,"0") })}</option>)}
              </select>
              <select value={startMinutes} onChange={e => setStartMinutes(e.target.value)} className="w-16 px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)">
                {Array.from({ length: 60 }, (_, i) => i)
                  .filter(m => !isToday || Number(startHours) > nowHour || m >= nowMin)
                  .map(m => <option key={m} value={m}>{trj("{padStart}m", { padStart: String(m).padStart(2,"0") })}</option>)}
              </select>
            </div>
          </div>
          <div className="col-span-2">
            <label className="block text-xs text-(--g-71717a) mb-1">{tr("Respawn Time")}</label>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1">
                <select value={respawnHours != null ? Math.floor(respawnHours) : ""}
                  onChange={e => {
                    const h = Number(e.target.value) || 0;
                    const m = respawnHours != null ? Math.round((respawnHours % 1) * 60) : 0;
                    setRespawnHours(h + m / 60); setRespawnError(null);
                  }}
                  className="w-20 px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)">
                  <option value="">{tr("h")}</option>
                  {Array.from({ length: 200 }, (_, i) => i).map(h => <option key={h} value={h}>{trj("{h}h", { h })}</option>)}
                </select>
                <select value={respawnHours != null ? Math.round((respawnHours % 1) * 60) : 0}
                  onChange={e => {
                    const m = Number(e.target.value) || 0;
                    const h = respawnHours != null ? Math.floor(respawnHours) : 0;
                    setRespawnHours(h + m / 60); setRespawnError(null);
                  }}
                  className="w-16 px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)">
                  {Array.from({ length: 60 }, (_, i) => i).map(m => <option key={m} value={m}>{trj("{m}m", { m })}</option>)}
                </select>
              </div>
              <span className="text-xs text-(--g-52525b)">
                {respawnHours != null ? `${Math.floor(respawnHours)}h ${Math.round((respawnHours % 1) * 60)}m` : "—"}
              </span>
            </div>
            {respawnError && <p className="mt-1 text-xs text-[#f87171]">{respawnError}</p>}
          </div>
          </>
        )}
        {spawnType === "fixed_schedule" && (
          <div className="col-span-2">
            <label className="block text-xs text-(--g-71717a) mb-1">{tr("Weekly Schedule")}{" "}<span className="text-(--g-52525b) ml-1">{tr("(your local time — saved as UTC)")}</span></label>
            <div className="space-y-1.5">
              {(Array.isArray(schedule) ? schedule : []).map((slot: ScheduleSlot, i: number) => (
                <div key={i} className="flex items-center gap-1.5">
                  <select value={slot.day} onChange={e => {
                    const updated = [...(Array.isArray(schedule) ? schedule : [])];
                    updated[i] = { ...updated[i], day: Number(e.target.value) };
                    setSchedule(updated);
                  }} className="w-16 px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)">
                    {DAYS.map((d, idx) => <option key={idx} value={idx}>{d}</option>)}
                  </select>
                  <input type="time" value={slot.time} onChange={e => {
                    const updated = [...(Array.isArray(schedule) ? schedule : [])];
                    updated[i] = { ...updated[i], time: e.target.value };
                    setSchedule(updated);
                  }} className="w-28 px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)" />
                  <SlotRepeatSelect slot={slot} tz={tz} onChange={next => {
                    const updated = [...(Array.isArray(schedule) ? schedule : [])];
                    updated[i] = next;
                    setSchedule(updated);
                  }} className="min-w-0 flex-1 px-2 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)" />
                  <button onClick={() => {
                    setSchedule((Array.isArray(schedule) ? schedule : []).filter((_, j) => j !== i));
                  }} className="text-(--g-71717a) hover:text-[#f87171] transition"><X className="w-3 h-3" /></button>
                </div>
              ))}
              <button type="button" onClick={() => setSchedule([...(Array.isArray(schedule) ? schedule : []), { day: 0, time: "21:00" }])} className="flex items-center gap-1 text-xs text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-27272a) px-3 py-2 rounded transition">
                <Plus className="w-4 h-4" />{" "}{tr("Add spawn time")}</button>
            </div>
          </div>
        )}
        <div>
          <label className="block text-xs text-(--g-71717a) mb-0.5">{tr("Category")}</label>
          {(() => {
            const isCustom = category && !BOSS_CATEGORIES.includes(category);
            return (
              <>
                <select value={isCustom ? "__custom__" : category} onChange={e => setCategory(e.target.value === "__custom__" ? "" : e.target.value)} className="w-full px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)">
                  <option value="">{tr("None")}</option>
                  {BOSS_CATEGORIES.map(c => <option key={c} value={c}>{tr(c)}</option>)}
                  <option value="__custom__">{tr("Other...")}</option>
                </select>
                {(isCustom || category === "") && (
                  <input value={category} onChange={e => setCategory(e.target.value)} placeholder={tr("Type custom category...")} className="mt-1 w-full px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) placeholder-(--g-52525b) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)" />
                )}
              </>
            );
          })()}
        </div>
        <div>
          <label className="block text-xs text-(--g-71717a) mb-0.5">{tr("Points")}</label>
          <input value={points} onChange={e => setPoints(e.target.value === "" ? 0 : Number(e.target.value))} type="number" className="w-full px-2.5 py-2 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none focus:ring-1 focus:ring-(--g-52525b)" />
        </div>
        <div className="col-span-2">
          <label className="block text-xs text-(--g-71717a) mb-1">{tr("Tags")}</label>
          <div className="flex flex-wrap gap-1.5">
            {BOSS_TAGS.map(t => (
              <label key={t} className={`flex items-center gap-1 px-2 py-1 rounded text-xs cursor-pointer transition ${tags.includes(t) ? "bg-(--g-18181b) text-(--g-d4d4d8) border-(--g-27272a)" : "bg-(--g-18181b) text-(--g-71717a) border border-(--g-27272a) hover:text-(--g-d4d4d8)"}`}>
                <input type="checkbox" checked={tags.includes(t)}
                  onChange={e => setTags(e.target.checked ? [...tags, t] : tags.filter(x => x !== t))}
                  className="sr-only" />
                {t}
              </label>
            ))}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-(--g-27272a) hover:bg-(--g-3f3f46) text-(--g-d4d4d8) cursor-pointer transition">
          <Image className="w-3.5 h-3.5" /> {imageUrl ? tr("Replace Image") : tr("Add Image")}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={e => { const file = e.target.files?.[0]; if (file) handleImageUpload(file); }}
            className="hidden" />
        </label>
        {imageUrl && (
          <div className="relative">
            <img src={imageUrl} alt={tr("Boss")} className="w-8 h-8 rounded object-cover border border-(--g-3f3f46)" />
            <button onClick={() => setImageUrl(null)} className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-(--g-3f3f46) text-(--g-fafafa) flex items-center justify-center hover:bg-(--g-52525b) transition">
              <X className="w-2.5 h-2.5" />
            </button>
          </div>
        )}
      </div>
      <button onClick={handleSave} disabled={saving} className="flex items-center gap-1 px-3 py-2 text-xs font-medium rounded bg-(--g-fafafa) hover:bg-(--g-e4e4e7) text-(--g-09090b) transition disabled:opacity-50 disabled:cursor-not-allowed">
        {saving ? <><Loader2 className="w-3 h-3 animate-spin" />{" "}{tr("Saving...")}</> : <><Save className="w-3 h-3" />{" "}{tr("Save")}</>}
      </button>
    </div>
  );
}
