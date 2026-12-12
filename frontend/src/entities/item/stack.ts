// Броня и оружие на складе не стакаются, всё остальное — да. В данных LU4 это ровно gear_type:
// null (зелья, ресурсы, рецепты, куски, книги) и Jewelry стакаются, Armor/Weapon/Shield и подтипы
// оружия — нет. Та же формула лежит в supabase/migrations/20261212000018.
export const isStackable = (i: { stackable?: boolean | null; gear_type?: string | null }): boolean =>
  typeof i.stackable === "boolean" ? i.stackable : !i.gear_type || i.gear_type === "Jewelry";
