import { useState, useEffect } from "react";
import { supabase, createServer, fetchVisibleGames, submitClaimRequest, getMyClaims, requestToJoin } from "@/entities";
import { useServer } from "@/entities/server/ServerContext";
import { useAuth } from "@/entities/session/AuthContext";
import { useCanCreateServer } from "@/features/server/model/useCanCreateServer";
import { Loader2, Plus, Key, Server, ArrowRight, LogOut, Gamepad2, Search, Shield, Clock, CheckCircle, XCircle, AlertTriangle } from "lucide-react";
import type { ClaimRequest } from "@/entities";

import { tr, trj } from "@/shared/i18n";
import { SITE_NAME } from "@/shared/config/selfHosted";
export function NoServerView() {
  const { refreshServers } = useServer();
  const { signOut, user } = useAuth();
  // Self-hosted: a clan is created once, on the first launch. Everyone else claims a character in it.
  const canCreate = useCanCreateServer();
  const [mode, setMode] = useState<"choose" | "create" | "join">("choose");
  const [serverName, setServerName] = useState("");
  const [guildName, setGuildName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [games, setGames] = useState<any[]>([]);
  const [selectedGame, setSelectedGame] = useState<any>(null);
  const [seed, setSeed] = useState(true);
  const [gamesLoading, setGamesLoading] = useState(true);

  // Claim feature: the site's clans are listed right away (usually just one)
  const [clans, setClans] = useState<{ id: string; name: string; join_by_request?: boolean }[] | null>(null);
  const [clanFilter, setClanFilter] = useState("");
  const [myClaims, setMyClaims] = useState<ClaimRequest[]>([]);
  const [claimsLoading, setClaimsLoading] = useState(true);
  const [claimServer, setClaimServer] = useState<any>(null);
  const [claimName, setClaimName] = useState("");
  const [claimSubmitting, setClaimSubmitting] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimSuccess, setClaimSuccess] = useState<string | null>(null);

  // Check for recent unlink notifications
  const [unlinkNotice, setUnlinkNotice] = useState<{ member_name: string; created_at: string } | null>(null);
  useEffect(() => {
    if (!user) return;
    (async () => {
      try {
        const { data } = await supabase.from("notifications")
          .select("metadata, created_at")
          .eq("user_id", user.id)
          .eq("type", "member_unlinked")
          .order("created_at", { ascending: false })
          .limit(1);
        if (data?.length) {
          const meta = data[0].metadata as any;
          setUnlinkNotice({ member_name: meta?.member_name ?? "a character", created_at: data[0].created_at });
        }
      } catch {}
    })();
  }, [user]);

  useEffect(() => {
    fetchVisibleGames()
      .then(setGames)
      .catch(() => setGames([]))
      .finally(() => setGamesLoading(false));
  }, []);

  // Load user's existing claims
  useEffect(() => {
    if (!user) return;
    getMyClaims()
      .then(setMyClaims)
      .catch(() => setMyClaims([]))
      .finally(() => setClaimsLoading(false));
  }, [user]);

  useEffect(() => {
    (async () => {
      try {
        const { data } = await supabase.from("servers").select("id, name, join_by_request").is("deleted_at", null).order("created_at").limit(200);
        const list = (data ?? []) as { id: string; name: string; join_by_request?: boolean }[];
        setClans(list);
        if (list.length === 1) setClaimServer(list[0]);
      } catch { setClans([]); }
    })();
  }, []);
  const filterText = clanFilter.trim().toLowerCase();
  const shownClans = (clans ?? []).filter(s => !filterText || s.name.toLowerCase().includes(filterText));

  // ── Join by request (servers.join_by_request): the character need not be added beforehand ──
  const joinMode = !!claimServer?.join_by_request;
  const joinClaim = joinMode ? myClaims.find(c => c.server_id === claimServer.id && c.is_join_request) : undefined;
  const [joinSending, setJoinSending] = useState(false);
  const [joinName, setJoinName] = useState("");
  const [joinEditing, setJoinEditing] = useState(false);
  const sendJoinRequest = async () => {
    if (!claimServer || joinName.trim().length < 2) return;
    setJoinSending(true); setClaimError(null);
    try {
      await requestToJoin(claimServer.id, joinName);
      setMyClaims(await getMyClaims());
      setJoinEditing(false);
    } catch (err: any) {
      setClaimError(err?.message || tr("Failed to submit claim"));
    } finally { setJoinSending(false); }
  };
  // While the request waits, look for the answer now and then; once accepted, the clan opens
  useEffect(() => {
    if (!joinMode || joinClaim?.status !== "pending") return;
    const t = setInterval(async () => {
      try {
        const claims = await getMyClaims();
        setMyClaims(claims);
        if (claims.some(c => c.server_id === claimServer.id && c.status === "accepted")) refreshServers();
      } catch { /* try again on the next tick */ }
    }, 20_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinMode, joinClaim?.status, claimServer?.id]);

  const handleSubmitClaim = async () => {
    if (!claimServer || !claimName.trim()) return;
    setClaimSubmitting(true);
    setClaimError(null);
    setClaimSuccess(null);
    try {
      await submitClaimRequest(claimServer.id, claimName.trim());
      setClaimSuccess(tr("Claim submitted for \"{trim}\" in {name}.", { trim: claimName.trim(), name: claimServer.name }));
      setClaimServer(clans?.length === 1 ? clans[0] : null);
      setClaimName("");
      getMyClaims().then(setMyClaims).catch(() => {});
    } catch (err: any) {
      setClaimError(err?.message || tr("Failed to submit claim"));
    } finally { setClaimSubmitting(false); }
  };

  const handleCreate = async () => {
    const serverTrimmed = serverName.trim();
    const guildTrimmed = guildName.trim();
    if (!serverTrimmed || !guildTrimmed || !selectedGame) return;
    setLoading(true);
    setError(null);
    try {
      // Check for duplicate server name (may fail if user has no server memberships yet — that's ok)
      try {
        const { data: existing } = await supabase
          .from("servers")
          .select("id")
          .eq("name", serverTrimmed)
          .maybeSingle();
        if (existing) {
          setError(tr("A server with this name already exists."));
          setLoading(false);
          return;
        }
      } catch {
        // RLS may block this query for new users — proceed anyway
      }
      const gameId = selectedGame.id === "custom" ? null : selectedGame.id;
      const isSeeded = selectedGame.id !== "custom" && seed;
      await createServer(serverTrimmed, gameId as any, isSeeded, guildTrimmed);
      await refreshServers();
    } catch (err: any) {
      setError(err?.message ?? tr("Failed to create server"));
      setLoading(false);
    }
  };

  const handleJoin = async () => {
    if (!inviteCode.trim()) return;
    // not `loading`: that one shows the "Creating your server" screen
    setJoining(true);
    setError(null);
    try {
      const { data, error: rpcErr } = await supabase.rpc("join_server_by_invite", { invite: inviteCode.trim() });
      if (rpcErr) throw rpcErr;
      if ((data as any)?.error) { setError(tr((data as any).error)); setJoining(false); return; }
      await refreshServers();
    } catch (err: any) {
      setError(err?.message ?? tr("Failed to join server"));
      setJoining(false);
    }
  };

  if (loading) {
    const isSeeded = selectedGame && selectedGame.id !== "custom" && seed;
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-4">
        <div className="text-center space-y-5">
          <div className="relative mx-auto w-12 h-12">
            <div className="absolute inset-0 rounded-full border-3 border-(--g-27272a)" />
            <div className="absolute inset-0 rounded-full border-3 border-t-(--g-a1a1aa) border-r-transparent border-b-transparent border-l-transparent animate-spin" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-(--g-fafafa)">{tr("Creating your server")}</h2>
            <p className="text-sm text-(--g-71717a) mt-1">
              {isSeeded ? tr("Seeding from {name}...", { name: selectedGame?.name ?? tr("templates") }) : tr("Setting up empty server...")}
            </p>
            {guildName.trim() && (
              <p className="text-xs text-(--g-52525b) mt-1">{trj("Assigning all bosses to {trim} (rotation mode)...", { trim: guildName.trim() })}</p>
            )}
            <p className="text-xs text-(--g-52525b) mt-2">{tr("This may take a few seconds")}</p>
          </div>
        </div>
      </div>
    );
  }

  if (mode === "choose") {
    // Before the answer comes, show the player's view: that is what almost everyone sees.
    const creating = canCreate === true;
    const separator = (
      <div className="flex items-center gap-3">
        <div className="flex-1 h-px bg-neutral-800/40" />
        <span className="text-[11px] text-neutral-600 font-mono">{tr("or")}</span>
        <div className="flex-1 h-px bg-neutral-800/40" />
      </div>
    );

    const claimBlock = (
      <div className="space-y-3">
        {creating && <p className="text-[11px] text-neutral-500 text-center">{tr("Claim your existing profile")}</p>}
        {claimSuccess && <p className="text-xs text-emerald-400 bg-emerald-500/5 border border-emerald-500/20 rounded-lg px-3 py-2"><CheckCircle className="w-3 h-3 inline mr-1" />{claimSuccess}</p>}
        {claimError && <p className="text-xs text-red-400 bg-red-500/5 border border-red-500/20 rounded-lg px-3 py-2"><AlertTriangle className="w-3 h-3 inline mr-1" />{claimError}</p>}

        {clans === null ? (
          <Loader2 className="w-4 h-4 text-neutral-500 animate-spin mx-auto" />
        ) : clans.length === 0 ? (
          <p className="text-xs text-amber-400/80 text-center py-1">{tr("There is no clan on this site yet. Ask your clan leader.")}</p>
        ) : !claimServer ? (
          <div className="space-y-2">
            {clans.length > 6 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-neutral-600 absolute left-3 top-1/2 -translate-y-1/2" />
                <input type="text" value={clanFilter} onChange={e => setClanFilter(e.target.value)}
                  placeholder={tr("Search your server...")} className="w-full bg-(--g-0d0e11) border border-neutral-800 rounded-lg pl-8 pr-3 py-2 text-xs text-white placeholder-neutral-600 outline-none focus:border-neutral-700 transition" />
              </div>
            )}
            <div className="max-h-60 overflow-y-auto space-y-1.5">
              {shownClans.map(s => (
                <button key={s.id} onClick={() => { setClaimServer(s); setClaimName(""); setClaimError(null); }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg bg-(--g-18191d)/60 border border-neutral-800/60 hover:bg-(--g-1c1d22) transition text-left">
                  <Server className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                  <span className="text-xs text-neutral-200">{s.name}</span>
                </button>
              ))}
              {shownClans.length === 0 && (
                <p className="text-xs text-amber-400/80 text-center py-1">{trj("No servers found matching \"{trim}\"", { trim: clanFilter.trim() })}</p>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-(--g-18191d) border border-neutral-700">
              <Server className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
              <span className="text-xs text-neutral-200">{claimServer.name}</span>
              {clans.length > 1 && (
                <button onClick={() => { setClaimServer(null); setClaimError(null); }} aria-label={tr("Choose another clan")} className="ml-auto text-neutral-500 hover:text-neutral-300"><XCircle className="w-3.5 h-3.5" /></button>
              )}
            </div>
            {joinMode ? (
              <div className="space-y-2">
                {joinClaim?.status === "pending" && !joinEditing ? (
                  <>
                    <p className="text-xs text-amber-300 bg-amber-500/5 border border-amber-500/20 rounded-lg px-3 py-2 flex items-start gap-1.5">
                      <Clock className="w-3.5 h-3.5 mt-px shrink-0" />
                      <span>{trj("Your request to join as «{name}» has been sent. The clan leader or an officer will accept it soon — this page opens the clan by itself.", { name: joinClaim.requested_name })}</span>
                    </p>
                    <button onClick={() => { setJoinName(joinClaim.requested_name); setJoinEditing(true); }} className="w-full text-[11px] text-neutral-500 hover:text-neutral-300 transition">{tr("Change the name in the request")}</button>
                  </>
                ) : joinClaim?.status === "accepted" ? (
                  <button onClick={() => refreshServers()} className="w-full py-2 rounded-lg text-xs font-bold bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20 transition">
                    {tr("Accepted — open the clan")}
                  </button>
                ) : (
                  <>
                    {joinClaim?.status === "declined" && (
                      <p className="text-xs text-red-400 bg-red-500/5 border border-red-500/20 rounded-lg px-3 py-2">
                        <XCircle className="w-3 h-3 inline mr-1" />{tr("Your request to join was declined.")}
                        {joinClaim.decline_reason && <span className="block text-neutral-500 mt-0.5">{trj("Reason: {decline_reason}", { decline_reason: joinClaim.decline_reason })}</span>}
                      </p>
                    )}
                    <p className="text-[11px] text-neutral-500">{tr("Type your character's name — the clan leader will accept the request, nothing has to be added beforehand.")}</p>
                    <input type="text" value={joinName} maxLength={32} onChange={e => setJoinName(e.target.value)} onKeyDown={e => e.key === "Enter" && sendJoinRequest()}
                      placeholder={tr("Your in-game name...")} className="w-full bg-(--g-0d0e11) border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white placeholder-neutral-600 outline-none focus:border-neutral-700 transition" />
                    <button onClick={sendJoinRequest} disabled={joinSending || joinName.trim().length < 2}
                      className="w-full py-2 rounded-lg text-xs font-bold bg-amber-500/10 border border-amber-500/30 text-amber-400 hover:bg-amber-500/20 transition disabled:opacity-40">
                      {joinSending ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : tr("Send a request to join")}
                    </button>
                  </>
                )}
              </div>
            ) : (
              <>
                <input type="text" value={claimName} onChange={e => setClaimName(e.target.value)} onKeyDown={e => e.key === "Enter" && handleSubmitClaim()}
                  placeholder={tr("Your in-game name...")} className="w-full bg-(--g-0d0e11) border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white placeholder-neutral-600 outline-none focus:border-neutral-700 transition" />
                <button onClick={handleSubmitClaim} disabled={claimSubmitting || !claimName.trim()}
                  className="w-full py-2 rounded-lg text-xs font-bold bg-amber-500/10 border border-amber-500/30 text-amber-400 hover:bg-amber-500/20 transition disabled:opacity-40">
                  {claimSubmitting ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : tr("Submit Claim")}
                </button>
              </>
            )}
          </div>
        )}

        {/* Existing claims */}
        {!claimsLoading && myClaims.length > 0 && (
          <div className="space-y-1">
            <p className="text-[11px] text-neutral-600">{tr("Your Claims")}</p>
            {myClaims.map(c => (
              <div key={c.id} className="px-3 py-1.5 rounded bg-(--g-18191d)/40 border border-neutral-800/40 text-xs space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-neutral-300 truncate flex-1">{c.server_name} · {c.requested_name}</span>
                  {c.status === "pending" && <span className="text-[11px] text-amber-400 flex items-center gap-0.5 shrink-0"><Clock className="w-3 h-3" />{tr("Pending")}</span>}
                  {c.status === "accepted" && <span className="text-[11px] text-emerald-400 flex items-center gap-0.5 shrink-0"><CheckCircle className="w-3 h-3" />{tr("Accepted")}</span>}
                  {c.status === "declined" && <span className="text-[11px] text-red-400 flex items-center gap-0.5 shrink-0"><XCircle className="w-3 h-3" />{tr("Declined")}</span>}
                </div>
                {c.status === "declined" && c.decline_reason && (
                  <p className="text-[11px] text-neutral-500">{trj("Reason: {decline_reason}", { decline_reason: c.decline_reason })}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );

    const inviteBlock = (
      <div className="space-y-2">
        {!creating && <p className="text-[11px] text-neutral-500 text-center">{tr("Officer? Enter the invite code from the clan leader")}</p>}
        <div className="flex gap-2">
          <input
            type="text"
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value)}
            placeholder={tr("Invite code...")}
            onKeyDown={(e) => e.key === "Enter" && handleJoin()}
            className="flex-1 bg-(--g-0d0e11) border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white placeholder-neutral-600 outline-none focus:border-neutral-700 transition-all duration-200 text-center font-mono"
          />
          <button
            onClick={handleJoin}
            disabled={joining || !inviteCode.trim()}
            className="px-4 py-2 rounded-lg text-xs font-bold bg-neutral-200 text-neutral-950 hover:bg-white transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {joining ? <Loader2 className="w-4 h-4 animate-spin" /> : tr("Join")}
          </button>
        </div>
        {error && <p className="text-xs text-[#f87171] text-center">{error}</p>}
      </div>
    );

    return (
      <div className="min-h-[60vh] flex items-center justify-center p-4">
        <div className="w-full max-w-sm">
          {/* ── Centered card ── */}
          <div className="rounded-xl border border-neutral-800/70 bg-(--g-121316) p-6 space-y-5">

            {/* ── Header ── */}
            <div className="text-center space-y-2">
              <span className="text-[11px] font-bold text-neutral-500 uppercase tracking-widest font-mono">{SITE_NAME}</span>
              <h2 className="text-(--g-fafafa) text-lg font-bold tracking-tight">{creating ? tr("Select a Game") : tr("Claim your existing profile")}</h2>
              <p className="text-xs text-neutral-400 max-w-[260px] mx-auto leading-relaxed">
                {creating
                  ? tr("Choose a game to start tracking bosses and activities.")
                  : tr("Enter your character's name in the clan. An officer approves the claim, and the clan opens for you.")}
              </p>
            </div>

            {/* ── Unlink notice ── */}
            {unlinkNotice && (
              <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-4 py-3 space-y-1">
                <p className="text-xs text-amber-400 font-medium flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" />{tr("Profile Unlinked")}</p>
                <p className="text-[11px] text-amber-400/80 leading-relaxed">
                  <strong>{unlinkNotice.member_name}</strong>{" "}{tr("was unlinked from your account by a server moderator. You can submit a new claim below to regain access.")}</p>
              </div>
            )}

            {creating ? (
              <>
                {/* ── Game options: only on the first launch, while the site has no clan ── */}
                <div className="space-y-2">
                  {gamesLoading ? (
                    <div className="flex justify-center py-4">
                      <Loader2 className="w-5 h-5 text-neutral-500 animate-spin" />
                    </div>
                  ) : (
                    games.map(g => (
                      <button
                        key={g.id}
                        onClick={() => { setSelectedGame(g); setMode("create"); }}
                        className="group w-full flex items-center gap-3 px-4 py-3 rounded-lg bg-(--g-18191d)/60 border border-neutral-800/60 hover:bg-(--g-1c1d22) transition-all duration-200 text-left"
                      >
                        {g.icon_url ? (
                          <img src={g.icon_url} alt={g.name} className="w-8 h-8 rounded-lg object-cover shrink-0" />
                        ) : (
                          <Gamepad2 className="w-4 h-4 text-neutral-500 shrink-0 group-hover:text-neutral-300 transition-colors duration-200" />
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-semibold text-neutral-200 group-hover:text-white transition-colors duration-200">
                            {g.name}
                          </p>
                          <p className="font-mono text-[11px] text-neutral-500">{trj("{length} spawn types preset", { length: g.supported_spawn_types?.length || 0 })}</p>
                        </div>
                        <ArrowRight className="w-4 h-4 text-neutral-600 shrink-0 group-hover:text-neutral-400 group-hover:translate-x-0.5 transition-all duration-200" />
                      </button>
                    ))
                  )}
                  <button
                    onClick={() => { setSelectedGame({ id: "custom", name: "Custom (no seed)" }); setMode("create"); }}
                    className="group w-full flex items-center gap-3 px-4 py-3 rounded-lg bg-(--g-18191d)/60 border border-neutral-800/60 hover:bg-(--g-1c1d22) transition-all duration-200 text-left"
                  >
                    <Plus className="w-4 h-4 text-neutral-500 shrink-0 group-hover:text-neutral-300 transition-colors duration-200" />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold text-neutral-200 group-hover:text-white transition-colors duration-200">{tr("Custom (no seed)")}</p>
                      <p className="font-mono text-[11px] text-neutral-500">{tr("Start with an empty server")}</p>
                    </div>
                    <ArrowRight className="w-4 h-4 text-neutral-600 shrink-0 group-hover:text-neutral-400 group-hover:translate-x-0.5 transition-all duration-200" />
                  </button>
                </div>
                {separator}
                {inviteBlock}
                {clans && clans.length > 0 && <>{separator}{claimBlock}</>}
              </>
            ) : (
              <>
                {claimBlock}
                {separator}
                {inviteBlock}
              </>
            )}

            {/* ── Sign out ── */}
            <button
              onClick={signOut}
              className="flex items-center justify-center gap-1 text-[11px] text-neutral-600 hover:text-neutral-400 transition-colors duration-200 w-full"
            >
              <LogOut className="w-3 h-3" />{" "}{tr("Sign Out")}</button>

          </div>
        </div>
      </div>
    );
  }

  if (mode === "create") {
    const isCustom = selectedGame?.id === "custom";
    const hasSeeds = !isCustom;
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-4">
        <div className="w-full max-w-sm">
          <div className="rounded-2xl border border-(--g-27272a) bg-(--g-18181b) p-6 space-y-4">
            <div className="text-center space-y-2">
              <span className="text-xs font-semibold tracking-widest uppercase text-(--g-71717a)">{SITE_NAME}</span>
              <h2 className="text-lg font-bold text-(--g-fafafa)">{tr("Create Server")}</h2>
              <p className="text-sm text-(--g-71717a)">
                {isCustom ? tr("Start with an empty server.") : tr("Based on {name}.", { name: selectedGame?.name ?? tr("templates") })}
              </p>
            </div>

            {hasSeeds && (
              <label className="flex items-center justify-between px-4 py-3 rounded-xl bg-(--g-18181b) border border-(--g-27272a) cursor-pointer hover:border-(--g-3f3f46) transition">
                <div className="text-left">
                  <p className="text-sm text-(--g-fafafa)">{trj("Seed with {name} templates", { name: selectedGame?.name })}</p>
                  <p className="text-xs text-(--g-71717a)">{tr("Pre-load bosses and activities")}</p>
                </div>
                <input type="checkbox" checked={seed} onChange={(e) => setSeed(e.target.checked)} className="w-4 h-4 rounded border-(--g-3f3f46) bg-(--g-18181b) text-(--g-a1a1aa) focus:ring-(--g-52525b)/50" />
              </label>
            )}

            <input
              type="text"
              value={serverName}
              onChange={(e) => setServerName(e.target.value)}
              placeholder={tr("Server name...")}
              autoFocus
              onKeyDown={(e) => e.key === "Enter" && handleCreate()}
              className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-sm text-(--g-fafafa) placeholder-(--g-71717a) outline-none focus:border-(--g-52525b) transition"
            />
            <input
              type="text"
              value={guildName}
              onChange={(e) => setGuildName(e.target.value)}
              placeholder={tr("Default guild name (required)...")}
              onKeyDown={(e) => e.key === "Enter" && handleCreate()}
              className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-sm text-(--g-fafafa) placeholder-(--g-71717a) outline-none focus:border-(--g-52525b) transition"
            />
            {error && <p className="text-xs text-[#f87171]">{error}</p>}
            <button
              onClick={handleCreate}
              disabled={loading || !serverName.trim() || !guildName.trim()}
              className="w-full py-2.5 rounded-lg font-medium text-sm bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition disabled:opacity-40 flex items-center justify-center gap-2"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Server className="w-4 h-4" />}{tr("Create Server")}</button>
            <button onClick={() => { setMode("choose"); setError(null); }} className="w-full text-xs text-(--g-52525b) hover:text-(--g-a1a1aa) transition">{tr("← Back")}</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="rounded-2xl border border-(--g-27272a) bg-(--g-18181b) p-6 space-y-4">
          <div className="text-center space-y-2">
            <span className="text-xs font-semibold tracking-widest uppercase text-(--g-71717a)">{SITE_NAME}</span>
            <h2 className="text-lg font-bold text-(--g-fafafa)">{tr("Join as Moderator")}</h2>
            <p className="text-sm text-(--g-71717a)">{tr("Ask the server owner for their invite code.")}</p>
          </div>
          <input type="text" value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} placeholder={tr("Enter invite code...")} autoFocus onKeyDown={(e) => e.key === "Enter" && handleJoin()} className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-sm text-(--g-fafafa) placeholder-(--g-71717a) outline-none focus:border-(--g-52525b) transition text-center" />
          {error && <p className="text-xs text-[#f87171]">{error}</p>}
          <button onClick={handleJoin} disabled={joining || !inviteCode.trim()} className="w-full py-2.5 rounded-lg font-medium text-sm bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition disabled:opacity-40 flex items-center justify-center gap-2">
            {joining ? <Loader2 className="w-4 h-4 animate-spin" /> : <Key className="w-4 h-4" />}{tr("Join Server")}</button>
          <button onClick={() => { setMode("choose"); setError(null); }} className="w-full text-xs text-(--g-52525b) hover:text-(--g-a1a1aa) transition">{tr("← Back")}</button>
        </div>
      </div>
    </div>
  );
}
