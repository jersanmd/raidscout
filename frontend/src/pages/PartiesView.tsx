import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown, Pencil, Plus, Trash2, X, Loader2, UsersRound, Trophy, UserPlus, AlertTriangle, Check } from "lucide-react";
import { tr, trj, LOCALE } from "@/shared/i18n";
import { useServer } from "@/entities/server/ServerContext";
import { useAuth } from "@/entities/session/AuthContext";
import {
  fetchPartyMultipliers, DEFAULT_PARTY_MULTIPLIERS,
  fetchRoster, fetchParties, createStaticParty, renameStaticParty, deleteStaticParty,
  putInParty, takeOutOfParty, setPartyLeader, type RosterMember, type PartyRow,
} from "@/entities";
import { compareStrength, findClass, classLabel, hasCharacter, roleCounts, PARTY_SIZE, ROLES, type ClassRole } from "@/shared/lib/l2Classes";
import { ClassBadge, ClassEmblem, RoleChips, SubclassList, ROLE_META } from "@/features/member/ui/CharacterBadges";
import { CharacterModal } from "@/features/member/ui/CharacterModal";

// Constant parties (up to 12 members, one of them the leader) and the clan's strength roster.
// Everyone in the clan sees them; the clan leader and officers change parties and anyone's
// character, a player only their own character.

const card = "bg-(--g-18181b) border border-(--g-27272a) rounded-xl";

function avgLevel(ms: RosterMember[]): number | null {
  const lv = ms.map(m => m.level).filter((l): l is number => l != null);
  return lv.length ? Math.round(lv.reduce((a, b) => a + b, 0) / lv.length) : null;
}

/** First free "Party N" name. */
function nextPartyName(parties: PartyRow[]): string {
  const taken = new Set(parties.map(p => p.name.toLowerCase()));
  for (let n = parties.length + 1; ; n++) {
    const name = tr("Party {n}", { n });
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export default function PartiesView() {
  const { currentServer } = useServer();
  const { user, isViewer } = useAuth();
  const serverId = currentServer?.id;
  const isStaff = !isViewer && (currentServer?.role === "owner" || currentServer?.role === "moderator");
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "strength" ? "strength" : "parties";
  const setTab = (t: "parties" | "strength") => setParams(t === "parties" ? {} : { tab: t }, { replace: true });

  const { data: roster = [], isLoading } = useQuery({ queryKey: ["roster", serverId], queryFn: () => fetchRoster(serverId!), enabled: !!serverId });
  const { data: parties = [] } = useQuery({ queryKey: ["parties", serverId], queryFn: () => fetchParties(serverId!), enabled: !!serverId });

  const [editing, setEditing] = useState<RosterMember | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const byId = useMemo(() => new Map(roster.map(m => [m.id, m])), [roster]);
  const partyOf = useMemo(() => {
    const map = new Map<string, PartyRow>();
    for (const p of parties) for (const id of p.member_ids) map.set(id, p);
    return map;
  }, [parties]);
  const me = roster.find(m => m.user_id === user?.id) ?? null;
  const unassigned = useMemo(() => roster.filter(m => !partyOf.has(m.id)).sort(compareStrength), [roster, partyOf]);

  const { data: partyMult = DEFAULT_PARTY_MULTIPLIERS } = useQuery({
    queryKey: ["party_multipliers", serverId],
    queryFn: () => fetchPartyMultipliers(serverId!),
    enabled: !!serverId,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["parties", serverId] });
    qc.invalidateQueries({ queryKey: ["roster", serverId] });
    qc.invalidateQueries({ queryKey: ["myMember", serverId] });
    // joining or leaving a party moves the points multiplier between ×0.5 solo and ×1
    qc.invalidateQueries({ queryKey: ["members", serverId] });
  };
  const run = async (fn: () => Promise<unknown>) => {
    setError(null); setBusy(true);
    try { await fn(); } catch (e: any) { setError(e?.message || String(e)); } finally { setBusy(false); refresh(); }
  };
  const names = (memberId?: string, party?: PartyRow) => ({ serverId: serverId!, memberName: memberId ? byId.get(memberId)?.name : undefined, partyName: party?.name });

  if (!serverId) return null;
  if (isLoading) return <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 text-(--g-71717a) animate-spin" /></div>;

  const full = parties.filter(p => p.member_ids.length >= PARTY_SIZE).length;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="w-10 h-10 rounded-lg bg-(--g-18181b) border border-(--g-27272a) flex items-center justify-center"><UsersRound className="w-5 h-5 text-(--g-a1a1aa)" /></div>
        <div>
          <h1 className="text-lg font-semibold text-(--g-fafafa)">{tr("Constant Parties")}</h1>
          <p className="text-xs text-(--g-71717a)">{tr("Parties of up to 12, their leaders and the clan's strength")}</p>
          {isStaff && <p className="text-[11px] text-(--g-52525b)">{trj("New members start at ×{solo} solo. Joining a party turns ×{solo} into ×{party}, leaving every party turns ×{party} into ×{solo}. Other multipliers stay as set. The values are set in Server Settings → DKP.", { solo: partyMult.solo, party: partyMult.party })}</p>}
        </div>
      </div>

      {/* The player's own character: the one thing every member fills in */}
      {me && (
        <div className={`${card} px-4 py-3 flex items-center gap-3 flex-wrap`}>
          <span className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("My character")}</span>
          {hasCharacter(me) ? (
            <>
              <ClassBadge name={me.class} level={me.level} />
              {(me.subclasses ?? []).some(s => s.class) && <span className="text-xs text-(--g-52525b)">{tr("subclasses:")}</span>}
              <SubclassList subclasses={me.subclasses} />
              {partyOf.get(me.id) && <span className="text-xs text-(--g-a1a1aa)">· {partyOf.get(me.id)!.name}</span>}
            </>
          ) : (
            <span className="text-xs text-amber-400">{tr("Fill in your class and level: the leader puts parties together by them.")}</span>
          )}
          <button onClick={() => setEditing(me)} className="ml-auto px-3 py-1.5 rounded-lg text-xs font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition">
            {hasCharacter(me) ? tr("Edit") : tr("Fill in")}
          </button>
        </div>
      )}

      <div className="flex items-center gap-1 border-b border-(--g-27272a)">
        {([["parties", tr("Parties"), UsersRound], ["strength", tr("Clan strength"), Trophy]] as const).map(([id, label, Icon]) => (
          <button key={id} onClick={() => setTab(id)}
            className={`px-3 py-1.5 rounded-t-md text-xs font-medium transition flex items-center gap-1 ${tab === id ? "bg-(--g-18181b) text-(--g-fafafa) border border-(--g-27272a) border-b-transparent" : "text-(--g-71717a) hover:text-(--g-d4d4d8)"}`}>
            <Icon className="w-3.5 h-3.5" />{label}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center gap-2 text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />{error}
          <button onClick={() => setError(null)} className="ml-auto"><X className="w-4 h-4" /></button>
        </div>
      )}

      {tab === "parties" ? (
        <>
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <span className="px-2 py-1 rounded-md bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa)">{tr("Parties:")} <b className="text-(--g-fafafa)">{parties.length}</b></span>
            <span className="px-2 py-1 rounded-md bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa)">{tr("Full (12/12):")} <b className="text-green-400">{full}</b></span>
            <span className="px-2 py-1 rounded-md bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa)">{tr("Not in a party:")} <b className="text-(--g-fafafa)">{unassigned.length}</b> {tr("of {n}", { n: roster.length })}</span>
            {isStaff && (
              <button disabled={busy} onClick={() => run(() => createStaticParty(serverId, nextPartyName(parties)))}
                className="ml-auto inline-flex items-center gap-1 px-3 py-1.5 rounded-lg font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition disabled:opacity-50">
                <Plus className="w-3.5 h-3.5" />{tr("New party")}
              </button>
            )}
          </div>

          {parties.length === 0 ? (
            <p className={`${card} text-sm text-(--g-71717a) text-center py-10`}>
              {isStaff ? tr("No parties yet. Press «New party», then add members to it.") : tr("The clan leader has not made any parties yet.")}
            </p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3 items-start">
              {parties.map(p => (
                <PartyCard key={p.id} party={p} roster={roster} byId={byId} partyOf={partyOf} isStaff={isStaff} busy={busy}
                  onRename={name => run(() => renameStaticParty(p.id, name))}
                  onDelete={() => run(() => deleteStaticParty(p.id, names(undefined, p)))}
                  onAdd={id => run(() => putInParty(p.id, id, names(id, p)))}
                  onRemove={id => run(() => takeOutOfParty(id, names(id, p)))}
                  onLeader={id => run(() => setPartyLeader(p.id, id, names(id ?? undefined, p)))}
                  onEdit={setEditing} />
              ))}
            </div>
          )}

          <div className={card}>
            <div className="px-4 py-3 border-b border-(--g-27272a) flex items-center gap-2">
              <h2 className="text-xs font-semibold text-(--g-a1a1aa) uppercase tracking-wider">{tr("Not in a party")}</h2>
              <span className="text-[11px] text-(--g-52525b)">{unassigned.length}</span>
              <span className="ml-auto"><RoleChips counts={roleCounts(unassigned)} /></span>
            </div>
            {unassigned.length === 0 ? (
              <p className="text-sm text-(--g-52525b) text-center py-6">{tr("Everyone is in a party.")}</p>
            ) : (
              <div className="divide-y divide-(--g-27272a)/60">
                {unassigned.map(m => {
                  const open = parties.filter(p => p.member_ids.length < PARTY_SIZE);
                  return (
                    <div key={m.id} className="px-4 py-2 flex items-center gap-3 flex-wrap">
                      <Link to={`/members/${m.id}`} className="text-sm text-(--g-fafafa) hover:underline min-w-[120px]">{m.name}</Link>
                      <ClassBadge name={m.class} level={m.level} />
                      <SubclassList subclasses={m.subclasses} />
                      {isStaff && open.length > 0 && (
                        <select aria-label={tr("Put {name} in a party", { name: m.name })} value="" disabled={busy}
                          onChange={e => { const p = parties.find(x => x.id === e.target.value); if (p) run(() => putInParty(p.id, m.id, names(m.id, p))); }}
                          className="ml-auto px-2 py-1 bg-(--g-09090b) border border-(--g-27272a) rounded-lg text-xs text-(--g-a1a1aa) focus:outline-none focus:border-(--g-52525b)">
                          <option value="">{tr("To party…")}</option>
                          {open.map(p => <option key={p.id} value={p.id}>{p.name} ({p.member_ids.length}/{PARTY_SIZE})</option>)}
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      ) : (
        <StrengthTab roster={roster} partyOf={partyOf} isStaff={isStaff} onEdit={setEditing} />
      )}

      {editing && (
        <CharacterModal member={editing} serverId={serverId} own={editing.user_id === user?.id}
          onClose={() => setEditing(null)} onSaved={refresh} />
      )}
    </div>
  );
}

// ── One party ───────────────────────────────────────────────

function PartyCard({ party, roster, byId, partyOf, isStaff, busy, onRename, onDelete, onAdd, onRemove, onLeader, onEdit }: {
  party: PartyRow;
  roster: RosterMember[];
  byId: Map<string, RosterMember>;
  partyOf: Map<string, PartyRow>;
  isStaff: boolean;
  busy: boolean;
  onRename: (name: string) => void;
  onDelete: () => void;
  onAdd: (memberId: string) => void;
  onRemove: (memberId: string) => void;
  onLeader: (memberId: string | null) => void;
  onEdit: (m: RosterMember) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [search, setSearch] = useState("");

  const members = party.member_ids.map(id => byId.get(id)).filter((m): m is RosterMember => !!m)
    .sort((a, b) => (a.id === party.leader_id ? -1 : b.id === party.leader_id ? 1 : compareStrength(a, b)));
  const count = members.length;
  const isFull = count >= PARTY_SIZE;
  const counts = roleCounts(members);
  const avg = avgLevel(members);

  const q = search.trim().toLowerCase();
  const candidates = q
    ? roster.filter(m => !party.member_ids.includes(m.id) && (m.name.toLowerCase().includes(q) || classLabel(m.class).toLowerCase().includes(q)))
        .sort((a, b) => Number(partyOf.has(a.id)) - Number(partyOf.has(b.id)) || compareStrength(a, b)).slice(0, 8)
    : [];

  return (
    <div className={`${card} p-3 space-y-2`} aria-label={tr("Party {name}", { name: party.name })}>
      <div className="flex items-center gap-2">
        {renaming != null ? (
          <form className="flex items-center gap-1 flex-1" onSubmit={e => { e.preventDefault(); onRename(renaming); setRenaming(null); }}>
            <input autoFocus value={renaming} maxLength={40} onChange={e => setRenaming(e.target.value)} aria-label={tr("Party name")}
              className="flex-1 min-w-0 px-2 py-1 bg-(--g-09090b) border border-(--g-3f3f46) rounded text-sm text-(--g-fafafa) focus:outline-none" />
            <button type="submit" className="p-1 text-green-400" title={tr("Save")}><Check className="w-4 h-4" /></button>
            <button type="button" onClick={() => setRenaming(null)} className="p-1 text-(--g-71717a)" title={tr("Cancel")}><X className="w-4 h-4" /></button>
          </form>
        ) : (
          <>
            <h3 className="text-sm font-semibold text-(--g-fafafa) truncate">{party.name}</h3>
            {isStaff && <button onClick={() => setRenaming(party.name)} className="text-(--g-52525b) hover:text-(--g-a1a1aa)" title={tr("Rename")}><Pencil className="w-3.5 h-3.5" /></button>}
          </>
        )}
        <span className={`ml-auto text-xs font-semibold tabular-nums ${isFull ? "text-green-400" : count >= 9 ? "text-amber-400" : "text-(--g-a1a1aa)"}`}>{count}/{PARTY_SIZE}</span>
        {isStaff && (confirmDelete ? (
          <span className="flex items-center gap-1">
            <button onClick={() => { setConfirmDelete(false); onDelete(); }} className="px-2 py-0.5 rounded text-[11px] bg-red-500/20 text-red-400 hover:bg-red-500/30">{tr("Delete")}</button>
            <button onClick={() => setConfirmDelete(false)} className="text-(--g-71717a)"><X className="w-3.5 h-3.5" /></button>
          </span>
        ) : (
          <button onClick={() => setConfirmDelete(true)} className="text-(--g-52525b) hover:text-[#f87171]" title={tr("Delete party")}><Trash2 className="w-3.5 h-3.5" /></button>
        ))}
      </div>

      <div className="h-1.5 rounded-full bg-(--g-27272a) overflow-hidden">
        <div className={`h-full ${isFull ? "bg-green-500" : "bg-(--g-a1a1aa)"}`} style={{ width: `${(count / PARTY_SIZE) * 100}%` }} />
      </div>

      <div className="flex items-center gap-2 flex-wrap text-[11px]">
        <RoleChips counts={counts} />
        {avg != null && <span className="text-(--g-71717a)">{tr("avg. level {avg}", { avg })}</span>}
        {count > 0 && !party.leader_id && <span className="text-amber-400">{tr("no leader")}</span>}
        {count > 0 && !counts.healer && <span className="text-amber-400">{tr("no healer")}</span>}
      </div>

      <div className="space-y-0.5">
        {members.map(m => {
          const leader = m.id === party.leader_id;
          return (
            <div key={m.id} className="group flex items-center gap-2 px-2 py-1 rounded-md hover:bg-(--g-09090b)">
              <ClassEmblem name={m.class} size="sm" />
              <Link to={`/members/${m.id}`} className={`text-sm truncate hover:underline ${leader ? "text-amber-200" : "text-(--g-fafafa)"}`}>{m.name}</Link>
              {leader && <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0 -ml-1" aria-label={tr("Party leader")} />}
              <span className="text-xs truncate" style={{ color: findClass(m.class) ? ROLE_META[findClass(m.class)!.role].color : "#71717a" }}>
                {m.class ? classLabel(m.class) : tr("not filled in")}
              </span>
              {m.level != null && <span className="text-xs text-(--g-a1a1aa) tabular-nums">{m.level}</span>}
              {(m.subclasses ?? []).some(s => s.class) && <SubclassList subclasses={m.subclasses} compact />}
              {isStaff && (
                <span className="ml-auto flex items-center gap-1 opacity-60 group-hover:opacity-100 transition">
                  <button disabled={busy} onClick={() => onLeader(leader ? null : m.id)} title={leader ? tr("Remove as leader") : tr("Make party leader")}
                    className={leader ? "text-amber-400" : "text-(--g-52525b) hover:text-amber-400"}><Crown className="w-3.5 h-3.5" /></button>
                  <button onClick={() => onEdit(m)} title={tr("Edit character")} className="text-(--g-52525b) hover:text-(--g-a1a1aa)"><Pencil className="w-3.5 h-3.5" /></button>
                  <button disabled={busy} onClick={() => onRemove(m.id)} title={tr("Remove from party")} className="text-(--g-52525b) hover:text-[#f87171]"><X className="w-3.5 h-3.5" /></button>
                </span>
              )}
            </div>
          );
        })}
        {count === 0 && <p className="text-xs text-(--g-52525b) px-2 py-2">{tr("No one in this party yet.")}</p>}
      </div>

      {isStaff && !isFull && (
        <div className="relative">
          <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-md border border-dashed border-(--g-3f3f46)">
            <UserPlus className="w-3.5 h-3.5 text-(--g-52525b)" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder={tr("Add: name or class…")} aria-label={tr("Add to {name}", { name: party.name })}
              className="flex-1 bg-transparent text-xs text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none" />
          </div>
          {candidates.length > 0 && (
            <div className="absolute z-20 left-0 right-0 mt-1 bg-(--g-0c0c0e) border border-(--g-27272a) rounded-lg shadow-xl overflow-hidden">
              {candidates.map(m => (
                <button key={m.id} disabled={busy} onClick={() => { onAdd(m.id); setSearch(""); }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-(--g-18181b) disabled:opacity-50">
                  <span className="text-sm text-(--g-fafafa)">{m.name}</span>
                  <ClassBadge name={m.class} level={m.level} />
                  {partyOf.get(m.id) && <span className="ml-auto text-[11px] text-amber-400">{tr("from «{name}»", { name: partyOf.get(m.id)!.name })}</span>}
                </button>
              ))}
            </div>
          )}
          {q && candidates.length === 0 && <p className="text-[11px] text-(--g-52525b) px-2 pt-1">{tr("No one found")}</p>}
        </div>
      )}
    </div>
  );
}

// ── Clan strength ───────────────────────────────────────────

function StrengthTab({ roster, partyOf, isStaff, onEdit }: {
  roster: RosterMember[];
  partyOf: Map<string, PartyRow>;
  isStaff: boolean;
  onEdit: (m: RosterMember) => void;
}) {
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<ClassRole | "">("");
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyEmpty, setOnlyEmpty] = useState(false);

  const filled = roster.filter(hasCharacter);
  const avg = avgLevel(filled);
  const withSubs = roster.filter(m => (m.subclasses ?? []).some(s => s.class)).length;
  const ranked = useMemo(() => [...roster].sort(compareStrength), [roster]);
  const rank = new Map(ranked.map((m, i) => [m.id, i + 1]));
  const q = search.trim().toLowerCase();
  const shown = ranked.filter(m =>
    (!q || m.name.toLowerCase().includes(q) || classLabel(m.class).toLowerCase().includes(q))
    && (!role || findClass(m.class)?.role === role)
    && (!onlyFree || !partyOf.has(m.id))
    && (!onlyEmpty || !hasCharacter(m)));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className={`${card} p-3`}>
          <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Filled in")}</p>
          <p className="text-lg font-bold text-(--g-fafafa)">{filled.length}<span className="text-sm text-(--g-52525b) font-normal">/{roster.length}</span></p>
        </div>
        <div className={`${card} p-3`}>
          <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Average level")}</p>
          <p className="text-lg font-bold text-(--g-fafafa)">{avg ?? "—"}</p>
        </div>
        <div className={`${card} p-3`}>
          <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("With subclasses")}</p>
          <p className="text-lg font-bold text-(--g-fafafa)">{withSubs}</p>
        </div>
        <div className={`${card} p-3`}>
          <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider mb-1">{tr("Roles")}</p>
          <RoleChips counts={roleCounts(roster)} size="md" />
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder={tr("Search: name or class…")}
          className="px-3 py-1.5 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-xs text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b) w-56" />
        <select value={role} onChange={e => setRole(e.target.value as ClassRole | "")} aria-label={tr("Role")}
          className="px-2 py-1.5 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-xs text-(--g-a1a1aa) focus:outline-none">
          <option value="">{tr("All roles")}</option>
          {ROLES.map(r => <option key={r} value={r}>{ROLE_META[r].label}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-xs text-(--g-a1a1aa)"><input type="checkbox" checked={onlyFree} onChange={e => setOnlyFree(e.target.checked)} />{tr("Not in a party")}</label>
        <label className="flex items-center gap-1.5 text-xs text-(--g-a1a1aa)"><input type="checkbox" checked={onlyEmpty} onChange={e => setOnlyEmpty(e.target.checked)} />{tr("Not filled in")}</label>
      </div>

      <div className={`${card} overflow-x-auto`}>
        <table className="w-full text-sm" aria-label={tr("Clan strength")}>
          <thead>
            <tr className="text-[11px] text-(--g-71717a) uppercase tracking-wider border-b border-(--g-27272a)">
              <th className="text-left py-2 px-3 w-10">#</th>
              <th className="text-left py-2 px-2">{tr("Character")}</th>
              <th className="text-left py-2 px-2">{tr("Class")}</th>
              <th className="text-left py-2 px-2">{tr("Subclasses")}</th>
              <th className="text-left py-2 px-2">{tr("Party")}</th>
              <th className="text-left py-2 px-2">{tr("Updated")}</th>
              {isStaff && <th className="w-8" />}
            </tr>
          </thead>
          <tbody>
            {shown.map(m => {
              const p = partyOf.get(m.id);
              return (
                <tr key={m.id} className={`border-b border-(--g-27272a)/50 ${hasCharacter(m) ? "" : "opacity-60"}`}>
                  <td className="py-2 px-3 text-xs text-(--g-52525b) tabular-nums">{hasCharacter(m) ? rank.get(m.id) : "—"}</td>
                  <td className="py-2 px-2"><Link to={`/members/${m.id}`} className="text-(--g-fafafa) hover:underline">{m.name}</Link></td>
                  <td className="py-2 px-2 whitespace-nowrap"><ClassBadge name={m.class} level={m.level} /></td>
                  <td className="py-2 px-2"><SubclassList subclasses={m.subclasses} /></td>
                  <td className="py-2 px-2 text-xs whitespace-nowrap">
                    {p ? <span className="inline-flex items-center gap-1 text-(--g-d4d4d8)">{p.leader_id === m.id && <Crown className="w-3 h-3 text-amber-400" />}{p.name}</span> : <span className="text-(--g-3f3f46)">—</span>}
                  </td>
                  <td className="py-2 px-2 text-xs text-(--g-52525b) whitespace-nowrap">
                    {m.character_updated_at ? new Date(m.character_updated_at).toLocaleDateString(LOCALE, { day: "numeric", month: "short" }) : "—"}
                  </td>
                  {isStaff && (
                    <td className="py-2 px-2"><button onClick={() => onEdit(m)} title={tr("Edit character")} className="text-(--g-52525b) hover:text-(--g-a1a1aa)"><Pencil className="w-3.5 h-3.5" /></button></td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 && <p className="text-sm text-(--g-52525b) text-center py-6">{trj("No one found")}</p>}
      </div>
      <p className="text-[11px] text-(--g-52525b)">{tr("Order: main class level, then the number of subclasses and their levels.")}</p>
    </div>
  );
}
