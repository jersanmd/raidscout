import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/entities/session/AuthContext";
import { useServer } from "@/entities/server/ServerContext";
import { supabase, isSupabaseConfigured } from "@/entities";
import { ExternalLink, X, MessageSquare } from "lucide-react";

import { tr } from "@/shared/i18n";
/**
 * Banner shown to server owners when Discord notifications aren't configured.
 * Guides them to link their Discord server and type &lt;prefix&gt;notifhere.
 */
export function DiscordWebhookBanner() {
  const { user } = useAuth();
  const { currentServer } = useServer();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useState(false);

  // Use React Query so it auto-updates when Discord is linked/unlinked
  const { data: configs, isLoading } = useQuery({
    queryKey: ["discord_configs", currentServer?.id],
    queryFn: async () => {
      if (!currentServer?.id || !isSupabaseConfigured()) return [];
      const { data } = await supabase
        .from("discord_configs")
        .select("id")
        .eq("raidscout_server_id", currentServer.id);
      return data ?? [];
    },
    enabled: !!currentServer?.id && isSupabaseConfigured(),
    staleTime: 30_000,
  });
  const hasNotifications = (configs?.length ?? 0) > 0;

  if (!user || !currentServer) return null;
  if (currentServer.role !== "owner" && currentServer.role !== "moderator") return null;
  // Don't flash banner while data is still loading
  if (isLoading) return null;
  // Hide once at least 1 Discord link exists
  if (hasNotifications) return null;
  if (dismissed) return null;

  return (
    <div className="bg-amber-950/60 border-b border-amber-800/60">
      <div className="max-w-[90rem] mx-auto px-4 py-2.5 flex items-center gap-3">
        {/* Icon */}
        <div className="shrink-0 flex items-center justify-center w-8 h-8 rounded-lg bg-amber-900/50">
          <MessageSquare className="w-4 h-4 text-amber-400" />
        </div>

        {/* Message */}
        <div className="flex-1 min-w-0">
          <p className="text-sm text-amber-200 font-medium">{tr("Discord notifications not set up")}</p>
          <p className="text-xs text-amber-400/80">{tr("Add the RaidScout bot to your Discord server, then type")}{" "}<code className="bg-amber-900/40 px-1 rounded">&lt;prefix&gt;notifhere</code>{" "}{tr("in your announcements channel to enable boss kill and spawn alerts.")}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => navigate("/server-settings?tab=integrations")}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-600 text-(--g-fafafa) hover:bg-amber-500 transition"
          >
            <ExternalLink className="w-3 h-3" />{tr("Link Discord")}</button>
          <button
            onClick={() => setDismissed(true)}
            className="p-1.5 text-amber-500 hover:text-amber-300 hover:bg-amber-900/40 rounded-md transition"
            title={tr("Dismiss")}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
