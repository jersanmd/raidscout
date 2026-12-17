import { supabase } from "@/shared/api/client";
import { tr } from "@/shared/i18n";
import type { PrimeSlot } from "@/shared/lib/primeTime";

// ── Prime time and Telegram (self-hosted) ───────────────────
// member_contacts is readable by members of the same clan only; set_member_contact checks who
// writes (the player their own, the clan owner and officers anyone's) and the values
// (20261220000000_member_contacts.sql).

export interface MemberContact {
  member_id: string;
  prime_time: PrimeSlot[];
  prime_note: string | null;
  telegram: string | null;
  updated_at: string;
}

/** The member's prime time and Telegram, or null when none is set or the visitor is not in the clan. */
export async function fetchMemberContact(memberId: string): Promise<MemberContact | null> {
  const { data, error } = await supabase
    .from("member_contacts")
    .select("member_id, prime_time, prime_note, telegram, updated_at")
    .eq("member_id", memberId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as MemberContact;
  return { ...row, prime_time: Array.isArray(row.prime_time) ? row.prime_time : [] };
}

/** Saves the prime time, note and Telegram; all empty removes them. */
export async function saveMemberContact(
  memberId: string,
  contact: { prime_time: PrimeSlot[]; prime_note: string; telegram: string },
): Promise<void> {
  const { error } = await supabase.rpc("set_member_contact", {
    p_member_id: memberId,
    p_prime_time: contact.prime_time,
    p_prime_note: contact.prime_note,
    p_telegram: contact.telegram,
  });
  if (error) throw new Error(tr(error.message));
}
