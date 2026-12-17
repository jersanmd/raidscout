import { useEffect, useState } from "react";
import { Loader2, UserPlus } from "lucide-react";
import { supabase, setJoinByRequest } from "@/entities";
import { useToast } from "@/shared/ui/ToastContext";
import { tr } from "@/shared/i18n";

/**
 * Server Settings → General. How new accounts get into the clan:
 * on  — nobody is added on the Members page first: the new player types a character name and sends
 *       a request; accepting it creates the character (or links one that has no account yet);
 * off — as before: the name must already be on the Members page, and the claim links it.
 */
export function JoinByRequestSwitch({ serverId, canEdit }: { serverId: string; canEdit: boolean }) {
  const { toast } = useToast();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    supabase.from("servers").select("join_by_request").eq("id", serverId).maybeSingle()
      .then(({ data }) => { if (!stale) setOn(!!(data as any)?.join_by_request); });
    return () => { stale = true; };
  }, [serverId]);

  const flip = async () => {
    if (on === null || !canEdit) return;
    setBusy(true);
    try {
      await setJoinByRequest(serverId, !on);
      setOn(!on);
      toast("success", !on ? tr("New accounts now join by request") : tr("New accounts now claim their character by name"));
    } catch (err: any) {
      toast("error", err?.message || tr("Could not save"));
    } finally { setBusy(false); }
  };

  return (
    <section className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-(--g-fafafa) flex items-center gap-2"><UserPlus className="w-4 h-4" />{tr("Join by request")}</h3>
        <button type="button" role="switch" aria-checked={!!on} aria-label={tr("Join by request")} onClick={flip} disabled={!canEdit || busy || on === null}
          className={`relative w-10 h-6 rounded-full transition shrink-0 disabled:opacity-50 ${on ? "bg-emerald-500" : "bg-(--g-3f3f46)"}`}>
          {busy || on === null
            ? <Loader2 className="w-3.5 h-3.5 animate-spin absolute top-[5px] left-[13px] text-white" />
            : <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />}
        </button>
      </div>
      <p className="text-xs text-(--g-71717a) leading-relaxed">
        {on
          ? tr("On: nobody has to be added on the Members page first. A new player types their character's name and sends a request; you accept or decline it in «Requests» at the top — on acceptance the character is created (or linked, if it already exists without an account).")
          : tr("Off: a new account types its character's name, and the claim links that character when you accept it.")}
      </p>
    </section>
  );
}
