import { useState, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerId, useServer } from "@/entities/server/ServerContext";
import { useToast } from "@/shared/ui/ToastContext";
import { useHasPermission } from "@/entities/server/ServerContext";
import { getDkpConfig, saveDkpConfig, writeAuditEntry, AuditAction, type DkpConfig } from "@/entities";
import { Coins, Loader2, Save, AlertTriangle } from "lucide-react";

import { tr } from "@/shared/i18n";
export function DkpSettingsTab() {
  const serverId = useServerId();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { currentServer } = useServer();
  const canManageDkp = currentServer?.role === "owner" || useHasPermission("can_manage_dkp");
  const [saveError, setSaveError] = useState<string | null>(null);

  if (!canManageDkp) {
    return <div className="p-6 text-center"><p className="text-xs text-(--g-71717a)">{tr("Only the server owner can manage DKP settings.")}</p></div>;
  }

  const { data: config, isLoading } = useQuery({
    queryKey: ["dkp_config", serverId],
    queryFn: () => getDkpConfig(serverId!),
    enabled: !!serverId,
  });

  const [enabled, setEnabled] = useState(false);
  const [multiplier, setMultiplier] = useState(1.0);
  const [hideFromPlayers, setHideFromPlayers] = useState(false);
  const [transfersEnabled, setTransfersEnabled] = useState(false);
  const [allowGift, setAllowGift] = useState(true);
  const [allowGameCurrency, setAllowGameCurrency] = useState(false);
  const [allowRealMoney, setAllowRealMoney] = useState(false);
  const [maxPoints, setMaxPoints] = useState(500);
  const [requireProof, setRequireProof] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (config) {
      setEnabled(config.enabled);
      setMultiplier(config.dkp_multiplier);
      setHideFromPlayers(config.hide_from_players ?? false);
      setTransfersEnabled(config.transfers_enabled ?? false);
      const kinds = config.transfer_kinds ?? ["gift"];
      setAllowGift(kinds.includes("gift"));
      setAllowGameCurrency(kinds.includes("game_currency"));
      setAllowRealMoney(kinds.includes("real_money"));
      setMaxPoints(config.transfer_max_points ?? 500);
      setRequireProof(config.transfer_requires_proof ?? false);
    }
  }, [config]);

  const kindsOf = () =>
    ["gift", "game_currency", "real_money"].filter((k, i) => [allowGift, allowGameCurrency, allowRealMoney][i]);

  const handleSave = async () => {
    if (!serverId) return;
    setSaving(true);
    setSaveError(null);
    try {
      await saveDkpConfig(serverId, {
        enabled,
        dkp_multiplier: multiplier,
        hide_from_players: hideFromPlayers,
        transfers_enabled: transfersEnabled,
        transfer_kinds: kindsOf(),
        transfer_max_points: maxPoints,
        transfer_requires_proof: requireProof,
      });
      queryClient.invalidateQueries({ queryKey: ["dkp_config", serverId] });
      writeAuditEntry({
        action: AuditAction.DKP_CONFIG_UPDATE,
        server_id: serverId,
        details: {
          enabled,
          dkp_multiplier: multiplier,
          hide_from_players: hideFromPlayers,
          transfers_enabled: transfersEnabled,
          transfer_kinds: kindsOf(),
          transfer_max_points: maxPoints,
        },
      });
      toast("success", tr("DKP settings saved."));
      setSaveError(null);
    } catch (err: any) {
      setSaveError(err?.message || tr("Failed to save. Only owners and moderators can update DKP settings."));
    } finally {
      setSaving(false);
    }
  };

  if (isLoading) {
    return <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 text-(--g-52525b) animate-spin" /></div>;
  }

  const hasChanges = !config || (
    enabled !== config.enabled ||
    multiplier !== config.dkp_multiplier ||
    hideFromPlayers !== (config.hide_from_players ?? false) ||
    transfersEnabled !== (config.transfers_enabled ?? false) ||
    JSON.stringify(kindsOf()) !== JSON.stringify(config.transfer_kinds ?? ["gift"]) ||
    maxPoints !== (config.transfer_max_points ?? 500) ||
    requireProof !== (config.transfer_requires_proof ?? false)
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Coins className="w-5 h-5 text-(--g-a1a1aa)" />
        <h3 className="text-lg font-bold text-(--g-fafafa)">{tr("DKP Settings")}</h3>
      </div>

      {/* Enable/Disable */}
      <section className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-(--g-fafafa)">{tr("Enable DKP")}</p>
            <p className="text-xs text-(--g-71717a) mt-0.5">{tr("Members earn DKP from boss kills. DKP can be spent on item bidding.")}</p>
          </div>
          <label className="relative inline-flex items-center cursor-pointer">
            <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} className="sr-only peer" />
            <div className="w-9 h-5 bg-(--g-3f3f46) rounded-full peer-checked:bg-(--g-52525b) transition after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-(--g-a1a1aa) after:rounded-full after:transition peer-checked:after:translate-x-4 peer-checked:after:bg-(--g-fafafa)" />
          </label>
        </div>
        <div className="flex items-center justify-between pt-3 border-t border-(--g-27272a)">
          <div>
            <p className="text-sm font-semibold text-(--g-fafafa)">{tr("Hide DKP from players")}</p>
            <p className="text-xs text-(--g-71717a) mt-0.5">{tr("When enabled, only staff can see DKP leaderboards, auctions, and history.")}</p>
          </div>
          <label className="relative inline-flex items-center cursor-pointer">
            <input type="checkbox" checked={hideFromPlayers} onChange={e => setHideFromPlayers(e.target.checked)} className="sr-only peer" />
            <div className="w-9 h-5 bg-(--g-3f3f46) rounded-full peer-checked:bg-(--g-52525b) transition after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-(--g-a1a1aa) after:rounded-full after:transition peer-checked:after:translate-x-4 peer-checked:after:bg-(--g-fafafa)" />
          </label>
        </div>
      </section>

      {/* DKP Multiplier */}
      <section className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-5 space-y-3">
        <p className="text-sm font-semibold text-(--g-fafafa)">{tr("DKP Multiplier")}</p>
        <p className="text-xs text-(--g-71717a)">{tr("DKP awarded = boss points × multiplier. 1.0 = same as leaderboard points.")}</p>
        <select
          value={multiplier}
          onChange={e => setMultiplier(parseFloat(e.target.value))}
          className="bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-sm text-(--g-fafafa) outline-none focus:border-(--g-52525b)"
        >
          <option value={0.5}>{tr("0.5x (half points)")}</option>
          <option value={1.0}>{tr("1.0x (same as points)")}</option>
          <option value={1.5}>1.5x</option>
          <option value={2.0}>{tr("2.0x (double points)")}</option>
        </select>
      </section>

      {/* Transfer of DKP between players */}
      <section className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-(--g-fafafa)">{tr("DKP transfers")}</p>
            <p className="text-xs text-(--g-71717a) mt-0.5">{tr("Players can hand points to each other and record what was paid and how.")}</p>
          </div>
          <label className="relative inline-flex items-center cursor-pointer">
            <input type="checkbox" checked={transfersEnabled} onChange={e => setTransfersEnabled(e.target.checked)} className="sr-only peer" />
            <div className="w-9 h-5 bg-(--g-3f3f46) rounded-full peer-checked:bg-(--g-52525b) transition after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-(--g-a1a1aa) after:rounded-full after:transition peer-checked:after:translate-x-4 peer-checked:after:bg-(--g-fafafa)" />
          </label>
        </div>

        {transfersEnabled && (
          <>
            <div className="pt-3 border-t border-(--g-27272a) space-y-2">
              <p className="text-xs font-medium text-(--g-a1a1aa)">{tr("Allowed ways to pay")}</p>
              {([
                [allowGift, setAllowGift, tr("Gift without payment")],
                [allowGameCurrency, setAllowGameCurrency, tr("Game currency")],
                [allowRealMoney, setAllowRealMoney, tr("Real money")],
              ] as [boolean, (v: boolean) => void, string][]).map(([value, set, label]) => (
                <label key={label} className="flex items-center gap-2 text-xs text-(--g-d4d4d8) cursor-pointer">
                  <input type="checkbox" checked={value} onChange={e => set(e.target.checked)} className="accent-amber-500" />
                  {label}
                </label>
              ))}
            </div>

            <div className="pt-3 border-t border-(--g-27272a) grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-(--g-a1a1aa) mb-1">{tr("Max DKP per transfer")}</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={maxPoints || ""}
                  onChange={e => setMaxPoints(parseInt(e.target.value, 10) || 0)}
                  className="w-full bg-(--g-0d0d11) border border-(--g-27272a) rounded px-2 py-1.5 text-xs text-(--g-d4d4d8) outline-none focus:border-(--g-52525b)"
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-xs text-(--g-d4d4d8) cursor-pointer">
                  <input type="checkbox" checked={requireProof} onChange={e => setRequireProof(e.target.checked)} className="accent-amber-500" />
                  {tr("Sale requires a payment proof link")}
                </label>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Save */}
      <div className="flex justify-end">
        <button
          onClick={handleSave}
          disabled={saving || !hasChanges}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition disabled:opacity-50 ${hasChanges ? "bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7)" : "bg-(--g-27272a) text-(--g-71717a)"}`}
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}{tr("Save DKP Settings")}</button>
      </div>

      {/* Save error */}
      {saveError && (
        <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-xs text-red-400 flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          {saveError}
        </div>
      )}
    </div>
  );
}
