import { Link } from "react-router-dom";
import { Crown, UsersRound } from "lucide-react";
import { tr } from "@/shared/i18n";
import { PARTY_SIZE, type Subclass } from "@/shared/lib/l2Classes";
import type { PartyRow } from "@/entities";
import { ClassBadge, SubclassList } from "./CharacterBadges";

const chip = "inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] border shrink-0";

/**
 * The constant party a member is in (the crown marks its leader), or «Solo». For the clan leader
 * and officers «Solo» is a list of parties with room, to put the player straight into one.
 */
export function PartyChip({ memberId, memberName, party, parties, onAssign, disabled }: {
  memberId: string;
  memberName: string;
  party?: PartyRow;
  parties: PartyRow[];
  onAssign?: (party: PartyRow) => void;
  disabled?: boolean;
}) {
  if (party) {
    return (
      <Link to="/parties" className={`${chip} border-emerald-800/60 bg-emerald-500/10 text-emerald-300 hover:border-emerald-600 transition`}
        title={party.leader_id === memberId ? tr("Party leader") : tr("Constant party")}>
        {party.leader_id === memberId ? <Crown className="w-3 h-3 text-amber-400" /> : <UsersRound className="w-3 h-3" />}
        {party.name}
      </Link>
    );
  }
  const open = parties.filter(p => p.member_ids.length < PARTY_SIZE);
  if (onAssign && open.length > 0) {
    return (
      <select value="" disabled={disabled} aria-label={tr("Put {name} in a party", { name: memberName })}
        title={tr("Solo: not in a constant party. Choose a party to put them in.")}
        onChange={e => { const p = open.find(x => x.id === e.target.value); if (p) onAssign(p); }}
        className={`${chip} border-amber-800/60 bg-amber-500/10 text-amber-300 outline-none cursor-pointer max-w-[120px]`}>
        <option value="">{tr("Solo")}</option>
        {open.map(p => <option key={p.id} value={p.id}>{tr("To {name}", { name: p.name })} ({p.member_ids.length}/{PARTY_SIZE})</option>)}
      </select>
    );
  }
  return <span className={`${chip} border-amber-800/60 bg-amber-500/10 text-amber-300`} title={tr("Not in a constant party")}>{tr("Solo")}</span>;
}

/** Profession and level, subclass signs with their levels: enough to see whom to take into a party. */
export function CharacterLine({ cls, level, subclasses }: { cls?: string | null; level?: number | null; subclasses?: Subclass[] | null }) {
  const hasSubs = (subclasses ?? []).some(s => s.class);
  if (!cls && level == null && !hasSubs) return null;
  return (
    <span className="inline-flex items-center gap-2 shrink-0">
      {(cls || level != null) && <ClassBadge name={cls} level={level} />}
      {hasSubs && <SubclassList subclasses={subclasses} compact />}
    </span>
  );
}
