import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cancelDkpTransfer, getDkpTransfers, transferDkp, type TransferInput } from "@/entities/dkp/transfers";

export const PAGE = 20;

export function useDkpTransfers(serverId: string | undefined, search: string, pages: number) {
  return useQuery({
    queryKey: ["dkp_transfers", serverId, search, pages],
    queryFn: () => getDkpTransfers(serverId!, { limit: PAGE * pages, search }),
    enabled: !!serverId,
  });
}

export function useTransferDkp(serverId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: TransferInput) => transferDkp(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["dkp_transfers", serverId] });
      queryClient.invalidateQueries({ queryKey: ["dkp_balance"] });
      queryClient.invalidateQueries({ queryKey: ["dkp_rankings", serverId] });
    },
  });
}

export function useCancelDkpTransfer(serverId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => cancelDkpTransfer(id, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["dkp_transfers", serverId] });
      queryClient.invalidateQueries({ queryKey: ["dkp_balance"] });
      queryClient.invalidateQueries({ queryKey: ["dkp_rankings", serverId] });
    },
  });
}
