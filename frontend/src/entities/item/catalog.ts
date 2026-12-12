import { supabase } from "@/shared/api/client";

export interface CatalogItem {
  id: string;
  name: string;
  grade: string | null;
  slot: string | null;
  set_name: string | null;
  gear_type: string | null;
  image_url: string | null;
  key_stat: string | null;
  is_rare: boolean;
  category_id: string | null;
  category: string | null;
  group_id: string | null;
  group_name: string | null;
}

/** Игра, чей каталог искать. У клана `game` может быть пустым (на самохосте его нечем выбрать
 *  в настройках), тогда берём игру фактически загруженных строк каталога. */
export async function resolveCatalogGame(preferred?: string | null): Promise<string> {
  if (preferred) return preferred;
  const { data } = await supabase
    .from("items")
    .select("game")
    .is("server_id", null)
    .not("game", "is", null)
    .neq("game", "")
    .limit(1);
  return (data as Array<{ game: string }> | null)?.[0]?.game ?? "";
}

export async function searchGameCatalog(
  game: string,
  query: string,
  opts: { slot?: string | null; grade?: string | null; group?: string | null; limit?: number } = {},
): Promise<CatalogItem[]> {
  const { data, error } = await supabase.rpc("search_game_catalog", {
    p_game: game,
    p_query: query.trim() || null,
    p_slot: opts.slot ?? null,
    p_grade: opts.grade ?? null,
    p_group: opts.group ?? null,
    p_limit: opts.limit ?? 12,
  });
  if (error) throw error;
  return (data ?? []) as CatalogItem[];
}

// копия предмета в клан из строки каталога: идемпотентно, цена DKP берётся из настройки клана
export async function addCatalogItemToServer(
  serverId: string,
  catalogItemId: string,
  opts: { dkpCost?: number | null; quantity?: number; grade?: string | null; categoryId?: string | null; isRare?: boolean | null } = {},
): Promise<string> {
  const { data, error } = await supabase.rpc("add_catalog_item_to_server", {
    p_server_id: serverId,
    p_catalog_item_id: catalogItemId,
    p_dkp_cost: opts.dkpCost ?? null,
    p_quantity: opts.quantity ?? 1,
    p_grade: opts.grade ?? null,
    p_category_id: opts.categoryId ?? null,
    p_is_rare: opts.isRare ?? null,
  });
  if (error) throw error;
  return data as string;
}
