import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/entities/session/AuthContext";
import { useServerId } from "@/entities/server/ServerContext";
import { getOpenCheckins, type OpenCheckins } from "@/entities";

const NONE: OpenCheckins = { linked: false, items: [], skew: 0 };

/**
 * The check-ins open right now in the current clan, for a player with a claimed character
 * (empty for everyone else). Refreshed every few seconds, so a code the officer opens shows up
 * on the boss card soon after.
 */
export function useOpenCheckins(): OpenCheckins {
  const { user, isViewer } = useAuth();
  const serverId = useServerId();
  const { data } = useQuery({
    queryKey: ["open_checkins", serverId, user?.id],
    queryFn: () => getOpenCheckins(serverId!),
    enabled: !!user && !!serverId && !isViewer,
    refetchInterval: 8_000,
    refetchOnWindowFocus: true,
    staleTime: 4_000,
  });
  return data ?? NONE;
}
