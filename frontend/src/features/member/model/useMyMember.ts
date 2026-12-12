import { useQuery } from "@tanstack/react-query";
import { supabase, type RosterMember } from "@/entities";
import { useAuth } from "@/entities/session/AuthContext";
import { useServer } from "@/entities/server/ServerContext";

/** The member linked to the signed-in account in the current clan, or null. */
export function useMyMember() {
  const { user } = useAuth();
  const { currentServer } = useServer();
  const serverId = currentServer?.id;
  return useQuery({
    queryKey: ["myMember", serverId, user?.id],
    queryFn: async (): Promise<RosterMember | null> => {
      const { data } = await supabase.from("members")
        .select("id, name, class, level, subclasses, character_updated_at, user_id, guild_id, avatar_path")
        .eq("server_id", serverId!).eq("user_id", user!.id).maybeSingle();
      if (!data) return null;
      const m = data as any;
      return { ...m, subclasses: Array.isArray(m.subclasses) ? m.subclasses : [] };
    },
    enabled: !!serverId && !!user?.id,
    staleTime: 60000,
  });
}
