import { supabase } from "@/shared/api/client";

export interface ItemStats {
  name: string;
  grade: string | null;
  is_rare?: boolean;
  rarity: string | null;
  slot: string | null;
  gear_type: string | null;
  weapon_class: string | null;
  key_stat: string | null;
  category_id?: string | null;
  category?: string | null;
  group?: string | null;
  set_variants?: {
    setName: string | null;
    setBonuses?: string[] | null;
    rareBonuses?: string[] | null;
    masterworkTotalBonuses?: string[] | null;
    current?: boolean;
  }[] | null;
  pdef: number | null;
  mdef: number | null;
  patk: number | null;
  matk: number | null;
  mp_bonus: number | null;
  weight: number | null;
  set_name: string | null;
  set_bonuses: string[] | null;
  rare_bonuses: string[] | null;
  masterwork_bonuses: unknown;
  enchant_stats: { level: number; [k: string]: unknown }[] | null;
  sa: unknown;
  recipes: number | null;
  from_catalog?: boolean;
}

export async function getItemStats(itemId: string): Promise<ItemStats | null> {
  const { data, error } = await supabase.rpc("get_item_stats", { p_item_id: itemId });
  if (error) throw error;
  return (data ?? null) as ItemStats | null;
}
