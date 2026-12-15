import { useState, useEffect, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/entities/session/AuthContext";
import { useServerId, useServer } from "@/entities/server/ServerContext";
import { useToast } from "@/shared/ui/ToastContext";
import { getPendingClaims, reviewClaimRequest, markClaimRead, getMyClaims, isSupabaseConfigured, supabase, uniqueChannelName, type PendingClaim, type ClaimRequest } from "@/entities";
import { writeAuditEntry, AuditAction } from "@/entities/audit/audit";
import { UserCheck, Check, X, Loader2 } from "lucide-react";

import { tr, trj, LOCALE } from "@/shared/i18n";
/**
 * Top bar claim notification badge.
 * Shows pending claim count for owners/moderators.
 * Dropdown lets them accept/decline claims inline.
 */
export function ClaimNotificationBadge() {
  const { user, isViewer, userRole } = useAuth();
  const { currentServer } = useServer();
  const serverId = useServerId();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState<string>("");
  const [decliningId, setDecliningId] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null); // request id being acted on
  // Join requests: a corrected character name, per request
  const [charNames, setCharNames] = useState<Record<string, string>>({});
  const PAGE_SIZE = 10;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Fetch pending claims for the current server
  const { data: pendingClaims = [], isLoading } = useQuery({
    queryKey: ["pending_claims", serverId],
    queryFn: () => getPendingClaims(serverId!),
    enabled: !!serverId && !!user && !isViewer,
    // The realtime subscription below is the primary signal (and the dropdown
    // refetches on open); this interval is only a safety net. At 30s it was a
    // permanent 2 req/min per client floor from the always-mounted Layout.
    refetchInterval: 120_000,
    refetchOnMount: true,
    staleTime: 60_000,
  });

  // Realtime subscription: detect new claims instantly
  useEffect(() => {
    if (!serverId || !isSupabaseConfigured()) return;
    const channel = supabase
      .channel(uniqueChannelName("claim-changes"))
      .on("postgres_changes",
        { event: "*", schema: "public", table: "member_claim_requests", filter: `server_id=eq.${serverId}` },
        () => {
          queryClient.invalidateQueries({ queryKey: ["pending_claims", serverId] });
          queryClient.invalidateQueries({ queryKey: ["members", serverId] });
          queryClient.invalidateQueries({ queryKey: ["my_claims"] });
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [serverId, queryClient]);

  // Refetch when opening dropdown
  const handleToggle = useCallback(() => {
    if (!open) {
      queryClient.invalidateQueries({ queryKey: ["pending_claims", serverId] });
      queryClient.refetchQueries({ queryKey: ["pending_claims", serverId] });
      setVisibleCount(PAGE_SIZE);
    }
    setOpen(!open);
  }, [open, serverId, queryClient]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest("[data-claim-badge]")) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // Characters not linked to any account: suggestions when correcting a join request's name
  const hasJoinRequests = pendingClaims.some(c => c.is_join_request);
  const { data: freeCharacters = [] } = useQuery({
    queryKey: ["free_characters", serverId],
    enabled: open && hasJoinRequests && !!serverId,
    queryFn: async () => {
      const { data } = await supabase.from("members").select("name").eq("server_id", serverId!).is("user_id", null).order("name").limit(500);
      return ((data ?? []) as { name: string }[]).map(m => m.name);
    },
  });

  const handleAccept = useCallback(async (requestId: string, requestedName: string, userEmail: string, memberName?: string) => {
    setActing(requestId);
    try {
      await reviewClaimRequest(requestId, "accept", undefined, memberName);
      queryClient.invalidateQueries({ queryKey: ["pending_claims", serverId] });
      // Accepting binds the requester's account to the member row, so Members
      // must refresh too — it otherwise kept showing the member as unclaimed,
      // with no Unlink action, until that cache aged out.
      queryClient.invalidateQueries({ queryKey: ["members", serverId] });
      queryClient.invalidateQueries({ queryKey: ["my_claims"] });
      writeAuditEntry({
        action: AuditAction.MEMBER_CLAIM_ACCEPT,
        server_id: serverId!,
        target_type: "claim",
        target_id: requestId,
        details: {
          requested_name: memberName?.trim() || requestedName,
          user_email: userEmail,
          server_name: currentServer?.name,
        },
      }).catch(() => {});
      toast("success", tr("\"{requestedName}\" claim accepted. They can now access the server.", { requestedName: memberName?.trim() || requestedName }));
    } catch (err: any) {
      toast("error", err?.message || tr("Failed to accept claim"));
      console.error("Failed to accept claim:", err?.message || err);
    } finally {
      setActing(null);
    }
  }, [serverId, queryClient, toast, currentServer]);

  const handleDecline = useCallback(async (requestId: string, requestedName: string, userEmail: string) => {
    if (!declineReason.trim()) return;
    setActing(requestId);
    try {
      await reviewClaimRequest(requestId, "decline", declineReason.trim());
      setDeclineReason("");
      setDecliningId(null);
      queryClient.invalidateQueries({ queryKey: ["pending_claims", serverId] });
      // A decline leaves the member row alone, but the requester's own claim
      // list has to show the new status.
      queryClient.invalidateQueries({ queryKey: ["my_claims"] });
      writeAuditEntry({
        action: AuditAction.MEMBER_CLAIM_DECLINE,
        server_id: serverId!,
        target_type: "claim",
        target_id: requestId,
        details: {
          requested_name: requestedName,
          user_email: userEmail,
          server_name: currentServer?.name,
          reason: declineReason.trim(),
        },
      }).catch(() => {});
      toast("success", tr("\"{requestedName}\" claim declined.", { requestedName }));
    } catch (err: any) {
      toast("error", err?.message || tr("Failed to decline claim"));
      console.error("Failed to decline claim:", err?.message || err);
    } finally {
      setActing(null);
    }
  }, [serverId, queryClient, declineReason, toast, currentServer]);

  // Also fetch the user's own claim notifications (for the green check indicator)
  const { data: myClaims = [] } = useQuery({
    queryKey: ["my_claims"],
    queryFn: getMyClaims,
    enabled: !!user && !isViewer,
    staleTime: 60_000,
  });

  const unreadResolved = myClaims.filter(c => (c.status === "accepted" || c.status === "declined") && !c.is_read);

  // Hide if no server, no user, viewer, or not owner/moderator
  // Leader, officers, and site admins (they review requests too)
  const isStaff = currentServer?.role === "owner" || currentServer?.role === "moderator" || userRole === "admin";
  if (!serverId || !user || isViewer || !isStaff) return null;

  const count = pendingClaims.length;
  const hasUnread = unreadResolved.length > 0;

  return (
    <div className="relative" data-claim-badge>
      <button
        onClick={handleToggle}
        className="relative flex items-center gap-1 px-2 py-1.5 rounded-lg text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition"
        title={tr("Member claims")}
      >
        <UserCheck className="w-4 h-4" />
        <span className="text-[11px] font-medium hidden sm:inline">{tr("Claims")}</span>
        {(count > 0 || hasUnread) && (
          <span className={`absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full text-[11px] font-bold flex items-center justify-center ${
            count > 0 ? "bg-red-500 text-white" : "bg-emerald-500 text-white"
          }`}>
            {count > 0 ? count : "✓"}
          </span>
        )}
      </button>

      {/* Dropdown */}
      {open && (
        <div className="absolute right-0 sm:right-0 left-1/2 sm:left-auto -translate-x-1/2 sm:translate-x-0 top-full mt-1 w-80 max-w-[calc(100vw-2rem)] bg-(--g-0d0d11) border border-(--g-1e1e2a) rounded-xl shadow-2xl z-50 overflow-hidden">
          {/* Header */}
          <div className="px-4 py-3 border-b border-(--g-1e1e2a) flex items-center justify-between">
            <div>
              <span className="text-xs font-semibold text-(--g-fafafa)">{tr("Member Claims")}</span>
              <span className="text-[11px] text-(--g-52525b) ml-1.5">{trj("{count} pending", { count })}</span>
            </div>
            <button onClick={() => setOpen(false)} className="text-(--g-52525b) hover:text-(--g-fafafa)"><X className="w-3.5 h-3.5" /></button>
          </div>

          {isLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="w-4 h-4 text-(--g-52525b) animate-spin" /></div>
          ) : count === 0 ? (
            <div className="px-4 py-8 text-center">
              <UserCheck className="w-6 h-6 text-(--g-3f3f46) mx-auto mb-2" />
              <p className="text-xs text-(--g-71717a)">{tr("No pending claims")}</p>
              {hasUnread && <p className="text-[11px] text-emerald-400 mt-1">{tr("You have resolved claims")}</p>}
            </div>
          ) : (
            <div className="overflow-y-auto divide-y divide-(--g-1e1e2a)/50">
              <datalist id="claim-free-characters">{freeCharacters.map(n => <option key={n} value={n} />)}</datalist>
              {pendingClaims.slice(0, visibleCount).map(claim => (
                <div key={claim.id} className="px-4 py-3 hover:bg-(--g-18181b)/50 transition">
                  {/* Name + email */}
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="min-w-0">
                      <p className="text-[13px] text-(--g-fafafa) font-medium truncate">{claim.requested_name}</p>
                      {claim.is_join_request && (
                        <p className={`text-[10px] font-medium ${claim.character_exists ? "text-sky-400" : "text-emerald-400"}`}>
                          {claim.character_exists ? tr("Join request · character exists, will be linked") : tr("Join request · new character, will be created")}
                        </p>
                      )}
                      <p className="text-[11px] text-(--g-52525b) truncate">{claim.user_email}</p>
                    </div>
                    <span className="text-[11px] text-(--g-52525b) shrink-0 mt-0.5">
                      {new Date(claim.created_at).toLocaleDateString(LOCALE, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>

                  {/* Join request: the name may be corrected before accepting */}
                  {claim.is_join_request && decliningId !== claim.id && (
                    <input type="text" list="claim-free-characters" value={charNames[claim.id] ?? ""}
                      onChange={e => setCharNames(prev => ({ ...prev, [claim.id]: e.target.value }))}
                      placeholder={tr("Correct the name (optional)")}
                      className="w-full mb-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-2.5 py-1.5 text-[11px] text-(--g-fafafa) outline-none focus:border-(--g-52525b) placeholder:text-(--g-52525b)" />
                  )}

                  {/* Actions */}
                  {decliningId === claim.id ? (
                    <div className="space-y-1.5">
                      <input type="text" placeholder={tr("Reason for decline...")} value={declineReason}
                        onChange={e => setDeclineReason(e.target.value)} onKeyDown={e => e.key === "Enter" && handleDecline(claim.id, claim.requested_name, claim.user_email)}
                        className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-2.5 py-1.5 text-[11px] text-(--g-fafafa) outline-none focus:border-red-500/50 placeholder:text-(--g-52525b)" autoFocus />
                      <div className="flex gap-1.5">
                        <button onClick={() => { setDecliningId(null); setDeclineReason(""); }}
                          className="flex-1 py-1.5 rounded-lg text-[11px] bg-(--g-27272a) text-(--g-a1a1aa) hover:text-(--g-fafafa) transition">{tr("Cancel")}</button>
                        <button onClick={() => handleDecline(claim.id, claim.requested_name, claim.user_email)} disabled={!declineReason.trim() || acting === claim.id}
                          className="flex-1 py-1.5 rounded-lg text-[11px] font-medium bg-red-500/20 text-red-400 hover:bg-red-500/30 disabled:opacity-30 transition">
                          {acting === claim.id ? <Loader2 className="w-3 h-3 animate-spin mx-auto" /> : tr("Confirm Decline")}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-1.5">
                      <button onClick={() => handleAccept(claim.id, claim.requested_name, claim.user_email, charNames[claim.id])} disabled={acting === claim.id}
                        className="flex-1 py-1.5 rounded-lg text-[11px] font-medium bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 transition disabled:opacity-40 flex items-center justify-center gap-1">
                        {acting === claim.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}{tr("Accept")}</button>
                      <button onClick={() => { setDecliningId(claim.id); setDeclineReason(""); }} disabled={acting === claim.id}
                        className="py-1.5 px-3 rounded-lg text-[11px] bg-(--g-27272a) text-(--g-a1a1aa) hover:text-red-400 hover:bg-red-500/10 transition disabled:opacity-40">
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {visibleCount < pendingClaims.length && (
                <button
                  onClick={() => setVisibleCount(v => v + PAGE_SIZE)}
                  className="w-full px-4 py-2.5 text-[11px] text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-18181b)/50 transition font-medium"
                >{trj("Load More ({v1} remaining)", { v1: pendingClaims.length - visibleCount })}</button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
