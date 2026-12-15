import { supabase } from "@/shared/api/client";
import { writeAuditEntry, AuditAction } from "@/entities/audit/audit";

export interface ClaimRequest {
  id: string;
  server_id: string;
  server_name: string;
  requested_name: string;
  /** a join request (servers.join_by_request): the character is created on acceptance */
  is_join_request?: boolean;
  status: "pending" | "accepted" | "declined";
  decline_reason: string | null;
  is_read: boolean;
  created_at: string;
  resolved_at: string | null;
}

export interface PendingClaim {
  id: string;
  user_id: string;
  user_email: string;
  requested_name: string;
  /** a join request (servers.join_by_request): the character need not exist yet */
  is_join_request?: boolean;
  /** a character with this name is already on the Members page */
  character_exists?: boolean;
  status: string;
  created_at: string;
}

/** Submit a claim request to join a server */
export async function submitClaimRequest(serverId: string, requestedName: string): Promise<string> {
  const { data, error } = await supabase.rpc("submit_claim_request", {
    p_server_id: serverId,
    p_requested_name: requestedName,
  });
  if (error) throw error;
  return data as string;
}

/** Join request for clans with join_by_request on: the character does not have to be on the
 *  Members page, it is created on acceptance. Sending again renames the pending request.
 *  Migration 20261222000000_join_by_request.sql */
export async function requestToJoin(serverId: string, name: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("request_to_join" as any, { p_server_id: serverId, p_name: name.trim() } as any);
  if (error) throw error;
  return (data as string | null) ?? null;
}

/** Leader, officers, site admin: new accounts join by request (on) or by naming their character (off) */
export async function setJoinByRequest(serverId: string, on: boolean): Promise<void> {
  const { error } = await supabase.rpc("set_join_by_request" as any, { p_server_id: serverId, p_on: on } as any);
  if (error) throw error;
}

/** Get pending claims for a server (owner/mod only) */
export async function getPendingClaims(serverId: string): Promise<PendingClaim[]> {
  const { data, error } = await supabase.rpc("get_pending_claims", {
    p_server_id: serverId,
  });
  if (error) throw error;
  return (data as PendingClaim[]) ?? [];
}

/** Get the current user's claims across all servers */
export async function getMyClaims(): Promise<ClaimRequest[]> {
  const { data, error } = await supabase.rpc("get_my_claims");
  if (error) throw error;
  return (data as ClaimRequest[]) ?? [];
}

/** Accept or decline a claim request (owner/mod only) */
export async function reviewClaimRequest(
  requestId: string,
  action: "accept" | "decline",
  reason?: string,
  /** join requests: a corrected character name (empty — the name from the request) */
  memberName?: string | null,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("review_claim_request", {
    p_request_id: requestId,
    p_action: action,
    p_reason: reason ?? null,
    p_member_name: memberName?.trim() || null,
  } as any);
  if (error) throw error;
  return data as string | null;
}

/** Unlink a claimed member — clears members.user_id (owner/mod only) */
export async function unlinkMember(memberId: string, serverId?: string): Promise<void> {
  // Read the name before the RPC — afterwards the binding is gone.
  let memberName: string | undefined;
  let sid = serverId;
  try {
    const { data } = await supabase.from("members").select("name, server_id").eq("id", memberId).single();
    memberName = (data as any)?.name;
    sid = sid ?? (data as any)?.server_id;
  } catch { /* non-critical */ }

  const { error } = await supabase.rpc("unlink_member", {
    p_member_id: memberId,
  });
  if (error) throw error;

  // Granting a claim is audited (MEMBER_CLAIM_ACCEPT); revoking it was not, so
  // the log showed claims accepted and never revoked.
  if (sid) {
    writeAuditEntry({
      action: AuditAction.MEMBER_UNLINK,
      server_id: sid,
      target_id: memberId,
      details: { member_name: memberName ?? memberId },
    });
  }
}

/** Mark a claim as read (player dismisses notification) */
export async function markClaimRead(claimId: string): Promise<void> {
  const { error } = await supabase
    .from("member_claim_requests")
    .update({ is_read: true })
    .eq("id", claimId);
  if (error) throw error;
}
