// Classes of the clan's game server, Lineage 2 "Lu4: Gamma" (MasterWork):
// https://masterwork.wiki/lu4-gamma/classes — 5 races, professions up to the 2nd, plus the
// dwarven mystic line (Geomancer, Terramancer). A member's class is stored by its Russian name,
// as the game and the wiki write it; `en` is shown in the English interface.
// Roles are this site's grouping for party composition, not something the wiki states.

import { LANG } from "@/shared/i18n";

export type ClassRole = "tank" | "healer" | "support" | "melee" | "dagger" | "archer" | "mage" | "summoner";
export type Race = "human" | "elf" | "darkelf" | "orc" | "dwarf";

export interface L2Class {
  name: string;
  en: string;
  race: Race;
  /** 0 = starting class, 1 = 1st profession, 2 = 2nd profession */
  tier: 0 | 1 | 2;
  role: ClassRole;
}

export const RACES: { id: Race; ru: string; en: string }[] = [
  { id: "human", ru: "Человек", en: "Human" },
  { id: "elf", ru: "Эльф", en: "Elf" },
  { id: "darkelf", ru: "Тёмный Эльф", en: "Dark Elf" },
  { id: "orc", ru: "Орк", en: "Orc" },
  { id: "dwarf", ru: "Гном", en: "Dwarf" },
];

const c = (name: string, en: string, race: Race, tier: 0 | 1 | 2, role: ClassRole): L2Class => ({ name, en, race, tier, role });

export const CLASSES: L2Class[] = [
  c("Воин", "Fighter", "human", 0, "melee"),
  c("Воитель", "Warrior", "human", 1, "melee"),
  c("Копейщик", "Warlord", "human", 2, "melee"),
  c("Гладиатор", "Gladiator", "human", 2, "melee"),
  c("Рыцарь", "Knight", "human", 1, "tank"),
  c("Паладин", "Paladin", "human", 2, "tank"),
  c("Мститель", "Dark Avenger", "human", 2, "tank"),
  c("Разбойник", "Rogue", "human", 1, "dagger"),
  c("Искатель Сокровищ", "Treasure Hunter", "human", 2, "dagger"),
  c("Стрелок", "Hawkeye", "human", 2, "archer"),
  c("Мистик", "Mystic", "human", 0, "mage"),
  c("Маг", "Wizard", "human", 1, "mage"),
  c("Волшебник", "Sorcerer", "human", 2, "mage"),
  c("Некромант", "Necromancer", "human", 2, "mage"),
  c("Колдун", "Warlock", "human", 2, "summoner"),
  c("Клерик", "Cleric", "human", 1, "healer"),
  c("Епископ", "Bishop", "human", 2, "healer"),
  c("Проповедник", "Prophet", "human", 2, "support"),

  c("Светлый Воин", "Elven Fighter", "elf", 0, "melee"),
  c("Светлый Рыцарь", "Elven Knight", "elf", 1, "tank"),
  c("Рыцарь Евы", "Temple Knight", "elf", 2, "tank"),
  c("Менестрель", "Swordsinger", "elf", 2, "support"),
  c("Разведчик", "Elven Scout", "elf", 1, "dagger"),
  c("Следопыт", "Plains Walker", "elf", 2, "dagger"),
  c("Серебряный Рейнджер", "Silver Ranger", "elf", 2, "archer"),
  c("Светлый Мистик", "Elven Mystic", "elf", 0, "mage"),
  c("Светлый Маг", "Elven Wizard", "elf", 1, "mage"),
  c("Певец Заклинаний", "Spellsinger", "elf", 2, "mage"),
  c("Последователь Стихий", "Elemental Summoner", "elf", 2, "summoner"),
  c("Оракул Евы", "Elven Oracle", "elf", 1, "healer"),
  c("Мудрец Евы", "Elven Elder", "elf", 2, "healer"),

  c("Тёмный Воин", "Dark Fighter", "darkelf", 0, "melee"),
  c("Тёмный Рыцарь", "Palus Knight", "darkelf", 1, "tank"),
  c("Рыцарь Шилен", "Shillien Knight", "darkelf", 2, "tank"),
  c("Танцор Смерти", "Bladedancer", "darkelf", 2, "support"),
  c("Ассасин", "Assassin", "darkelf", 1, "dagger"),
  c("Странник Бездны", "Abyss Walker", "darkelf", 2, "dagger"),
  c("Призрачный Рейнджер", "Phantom Ranger", "darkelf", 2, "archer"),
  c("Тёмный Мистик", "Dark Mystic", "darkelf", 0, "mage"),
  c("Тёмный Маг", "Dark Wizard", "darkelf", 1, "mage"),
  c("Заклинатель Ветра", "Spellhowler", "darkelf", 2, "mage"),
  c("Последователь Тьмы", "Phantom Summoner", "darkelf", 2, "summoner"),
  c("Оракул Шилен", "Shillien Oracle", "darkelf", 1, "healer"),
  c("Мудрец Шилен", "Shillien Elder", "darkelf", 2, "healer"),

  c("Орк Боец", "Orc Fighter", "orc", 0, "melee"),
  c("Налётчик", "Orc Raider", "orc", 1, "melee"),
  c("Разрушитель", "Destroyer", "orc", 2, "melee"),
  c("Монах", "Orc Monk", "orc", 1, "melee"),
  c("Тиран", "Tyrant", "orc", 2, "melee"),
  c("Орк Адепт", "Orc Mystic", "orc", 0, "support"),
  c("Шаман", "Orc Shaman", "orc", 1, "support"),
  c("Верховный Шаман", "Overlord", "orc", 2, "support"),
  c("Вестник Войны", "Warcryer", "orc", 2, "support"),

  c("Подмастерье", "Dwarven Fighter", "dwarf", 0, "melee"),
  c("Собиратель", "Scavenger", "dwarf", 1, "melee"),
  c("Охотник за Наградой", "Bounty Hunter", "dwarf", 2, "melee"),
  c("Ремесленник", "Artisan", "dwarf", 1, "melee"),
  c("Кузнец", "Warsmith", "dwarf", 2, "melee"),
  c("Гном Мистик", "Dwarven Mystic", "dwarf", 0, "mage"),
  c("Геомант", "Geomancer", "dwarf", 1, "mage"),
  c("Террамант", "Terramancer", "dwarf", 2, "mage"),
];

/** What a member picks: clan members all have their 2nd profession, and a subclass starts at it. */
export const PROFESSIONS: L2Class[] = CLASSES.filter(cl => cl.tier === 2);

/** Other Russian names some clients and sites use for the same professions. */
const ALIASES: Record<string, string> = {
  "Тёмный Танцор": "Танцор Смерти",
  "Наёмный Убийца": "Странник Бездны",
  "Фантом": "Призрачный Рейнджер",
  "Спектрал": "Последователь Тьмы",
  "Полководец": "Копейщик",
};

/** Roles in the order a party is read: who holds, heals and buffs, then damage. */
export const ROLES: ClassRole[] = ["tank", "healer", "support", "melee", "dagger", "archer", "mage", "summoner"];

const norm = (s: string) => s.trim().toLowerCase().replace(/ё/g, "е");
const BY_NAME = new Map<string, L2Class>();
for (const cl of CLASSES) { BY_NAME.set(norm(cl.name), cl); BY_NAME.set(norm(cl.en), cl); }
for (const [alias, name] of Object.entries(ALIASES)) BY_NAME.set(norm(alias), BY_NAME.get(norm(name))!);

/** The class by its Russian or English name, any case. */
export function findClass(name?: string | null): L2Class | undefined {
  return name ? BY_NAME.get(norm(name)) : undefined;
}

/** A stored class name as this interface shows it; a name that is not in the list stays as typed. */
export function classLabel(name?: string | null): string {
  if (!name) return "";
  const cl = findClass(name);
  return cl ? (LANG === "en" ? cl.en : cl.name) : name;
}

export function raceLabel(race: Race): string {
  const r = RACES.find(x => x.id === race)!;
  return LANG === "en" ? r.en : r.ru;
}

// ── Characters ──────────────────────────────────────────────

export interface Subclass { class: string; level: number | null }

export interface Character {
  name: string;
  class: string | null;
  level: number | null;
  subclasses: Subclass[] | null;
}

export const MAX_SUBCLASSES = 3;
export const MAX_LEVEL = 99;
export const PARTY_SIZE = 12;

export function hasCharacter(m: Pick<Character, "class" | "level">): boolean {
  return !!m.class || m.level != null;
}

/**
 * Strongest first: by main level, then by how many subclasses and their levels; ties by name.
 * Members who filled in nothing go last.
 */
export function compareStrength(a: Character, b: Character): number {
  const subs = (m: Character) => (m.subclasses ?? []).filter(s => s.class);
  return (b.level ?? -1) - (a.level ?? -1)
    || subs(b).length - subs(a).length
    || subs(b).reduce((n, s) => n + (s.level ?? 0), 0) - subs(a).reduce((n, s) => n + (s.level ?? 0), 0)
    || a.name.localeCompare(b.name);
}

/** How many members of each role; a class outside the list counts as no role. */
export function roleCounts(members: Pick<Character, "class">[]): Partial<Record<ClassRole, number>> {
  const out: Partial<Record<ClassRole, number>> = {};
  for (const m of members) {
    const role = findClass(m.class)?.role;
    if (role) out[role] = (out[role] ?? 0) + 1;
  }
  return out;
}
