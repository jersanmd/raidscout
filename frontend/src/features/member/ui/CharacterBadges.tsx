import {
  Shield, Heart, Sparkles, Sword, Swords, Target, Flame, Ghost, CircleHelp,
  Tornado, ShieldPlus, PawPrint, Gem, Bird, Skull, Cat, Cross, Sun, Box, Music, Feather, MoonStar,
  Snowflake, Orbit, Leaf, Zap, Drama, EyeOff, Crosshair, Wind, Droplet, Axe, HandMetal, Crown,
  Megaphone, Coins, Anvil, Mountain, type LucideIcon,
} from "lucide-react";
import { tr } from "@/shared/i18n";
import { findClass, classLabel, ROLES, type ClassRole, type Subclass } from "@/shared/lib/l2Classes";

export const ROLE_META: Record<ClassRole, { label: string; color: string; icon: LucideIcon }> = {
  tank: { label: tr("Tank"), color: "#60a5fa", icon: Shield },
  healer: { label: tr("Healer"), color: "#4ade80", icon: Heart },
  support: { label: tr("Buffer"), color: "#facc15", icon: Sparkles },
  melee: { label: tr("Melee"), color: "#f87171", icon: Sword },
  dagger: { label: tr("Dagger"), color: "#fb923c", icon: Swords },
  archer: { label: tr("Archer"), color: "#22d3ee", icon: Target },
  mage: { label: tr("Nuker"), color: "#c084fc", icon: Flame },
  summoner: { label: tr("Summoner"), color: "#f472b6", icon: Ghost },
};

// One sign per 2nd profession, after what the profession is known for (its signature skill,
// weapon or summon). Drawn with this site's icon set, not the game's artwork. Starting classes
// and 1st professions show their role's icon.
export const GLYPHS: Record<string, LucideIcon> = {
  "Копейщик": Tornado,              // Warlord: polearm whirlwind
  "Гладиатор": Swords,              // dual swords
  "Паладин": ShieldPlus,            // holy shield
  "Мститель": PawPrint,             // Dark Avenger: dark panther
  "Искатель Сокровищ": Gem,         // treasure
  "Стрелок": Bird,                  // Hawkeye
  "Волшебник": Flame,               // Sorcerer: fire
  "Некромант": Skull,               // corpses and curses
  "Колдун": Cat,                    // Warlock: the cats
  "Епископ": Cross,                 // heal and resurrection
  "Проповедник": Sun,               // Prophet: blessings
  "Рыцарь Евы": Box,                // Temple Knight: cubics
  "Менестрель": Music,              // Swordsinger: songs
  "Следопыт": Feather,              // Plains Walker: light and fast
  "Серебряный Рейнджер": MoonStar,  // silver moon
  "Певец Заклинаний": Snowflake,    // Spellsinger: water and ice
  "Последователь Стихий": Orbit,    // Elemental Summoner
  "Мудрец Евы": Leaf,               // Elven Elder
  "Рыцарь Шилен": Zap,              // Shillien Knight: lightning strike
  "Танцор Смерти": Drama,           // Bladedancer: dances
  "Странник Бездны": EyeOff,        // Abyss Walker: stealth, blinding blow
  "Призрачный Рейнджер": Crosshair, // Phantom Ranger
  "Заклинатель Ветра": Wind,        // Spellhowler: hurricane
  "Последователь Тьмы": Ghost,      // Phantom Summoner: shadows
  "Мудрец Шилен": Droplet,          // Shillien Elder
  "Разрушитель": Axe,               // Destroyer: two-handed frenzy
  "Тиран": HandMetal,               // Tyrant: fists
  "Верховный Шаман": Crown,         // Overlord
  "Вестник Войны": Megaphone,       // Warcryer: war chants
  "Охотник за Наградой": Coins,     // Bounty Hunter: spoil
  "Кузнец": Anvil,                  // Warsmith
  "Террамант": Mountain,            // Terramancer: earth
};

function glyphOf(name?: string | null): { Icon: LucideIcon; color: string } | null {
  const cl = findClass(name);
  if (!cl) return null;
  return { Icon: GLYPHS[cl.name] ?? ROLE_META[cl.role].icon, color: ROLE_META[cl.role].color };
}

/** The profession's sign alone, in its role's colour; a class outside the list gets a question mark. */
export function ClassIcon({ name, className = "w-3.5 h-3.5" }: { name?: string | null; className?: string }) {
  const g = glyphOf(name);
  if (!g) return <CircleHelp className={className} style={{ color: "#52525b" }} aria-hidden />;
  return <g.Icon className={className} style={{ color: g.color }} aria-hidden />;
}

const EMBLEM = {
  xs: { box: "w-4 h-4", icon: "w-2.5 h-2.5" },
  sm: { box: "w-5 h-5", icon: "w-3 h-3" },
  md: { box: "w-8 h-8", icon: "w-4 h-4" },
  lg: { box: "w-10 h-10", icon: "w-5 h-5" },
};

/** The profession's sign in a round emblem tinted by its role; the name shows on hover. */
export function ClassEmblem({ name, size = "sm" }: { name?: string | null; size?: keyof typeof EMBLEM }) {
  const g = glyphOf(name);
  const color = g?.color ?? "#52525b";
  const Icon = g?.Icon ?? CircleHelp;
  return (
    <span aria-hidden title={name ? classLabel(name) : undefined}
      className={`${EMBLEM[size].box} inline-flex items-center justify-center rounded-full border shrink-0`}
      style={{ color, borderColor: `${color}66`, backgroundColor: `${color}1f` }}>
      <Icon className={EMBLEM[size].icon} />
    </span>
  );
}

/** "Gladiator 74", coloured by role. */
export function ClassBadge({ name, level, dim }: { name?: string | null; level?: number | null; dim?: boolean }) {
  if (!name && level == null) return <span className="text-(--g-52525b) text-xs">{tr("not filled in")}</span>;
  const role = findClass(name)?.role;
  return (
    <span className={`inline-flex items-center gap-1 text-xs ${dim ? "opacity-80" : ""}`}>
      <ClassEmblem name={name} size="xs" />
      <span style={{ color: role ? ROLE_META[role].color : "#d4d4d8" }}>{name ? classLabel(name) : tr("No class")}</span>
      {level != null && <span className="text-(--g-a1a1aa) tabular-nums">{level}</span>}
    </span>
  );
}

/** Subclasses as "Bishop 76 · Warlock 60"; `compact` shows the sign and level only. */
export function SubclassList({ subclasses, compact }: { subclasses?: Subclass[] | null; compact?: boolean }) {
  const subs = (subclasses ?? []).filter(s => s.class);
  if (!subs.length) return <span className="text-(--g-3f3f46) text-xs">—</span>;
  if (compact) {
    return (
      <span className="inline-flex items-center gap-1.5" title={subs.map(s => `${classLabel(s.class)} ${s.level ?? "?"}`).join(", ")}>
        {subs.map((s, i) => (
          <span key={i} className="inline-flex items-center gap-0.5 text-[11px] text-(--g-a1a1aa) tabular-nums">
            <ClassEmblem name={s.class} size="xs" />{s.level ?? "?"}
          </span>
        ))}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
      {subs.map((s, i) => <ClassBadge key={i} name={s.class} level={s.level} dim />)}
    </span>
  );
}

/** How many tanks, healers, buffers… — only the roles present. */
export function RoleChips({ counts, size = "sm" }: { counts: Partial<Record<ClassRole, number>>; size?: "sm" | "md" }) {
  const present = ROLES.filter(r => counts[r]);
  if (!present.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {present.map(r => {
        const { icon: Icon, color, label } = ROLE_META[r];
        return (
          <span key={r} title={label}
            className={`inline-flex items-center gap-1 rounded-md border border-(--g-27272a) bg-(--g-09090b) ${size === "md" ? "px-2 py-1 text-xs" : "px-1.5 py-0.5 text-[11px]"}`}>
            <Icon className="w-3 h-3" style={{ color }} />
            {size === "md" && <span className="text-(--g-a1a1aa)">{label}</span>}
            <span className="text-(--g-fafafa) tabular-nums">{counts[r]}</span>
          </span>
        );
      })}
    </span>
  );
}
