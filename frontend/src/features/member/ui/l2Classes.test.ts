import { describe, it, expect } from "vitest";
import { CLASSES, RACES, PROFESSIONS, findClass, compareStrength, roleCounts, hasCharacter, type Character } from "@/shared/lib/l2Classes";
import { GLYPHS } from "@/features/member/ui/CharacterBadges";

const ch = (name: string, cls: string | null, level: number | null, subs: [string, number | null][] = []): Character =>
  ({ name, class: cls, level, subclasses: subs.map(([c, l]) => ({ class: c, level: l })) });

describe("Lu4: Gamma classes", () => {
  it("has the 5 races of the server and unique names", () => {
    expect(RACES.map(r => r.id)).toEqual(["human", "elf", "darkelf", "orc", "dwarf"]);
    expect(new Set(CLASSES.map(c => c.name)).size).toBe(CLASSES.length);
    expect(new Set(CLASSES.map(c => c.en)).size).toBe(CLASSES.length);
    for (const r of RACES) expect(CLASSES.some(c => c.race === r.id)).toBe(true);
  });

  it("offers only the 2nd professions, each with a sign of its own", () => {
    expect(PROFESSIONS.length).toBe(32);
    expect(PROFESSIONS.every(p => p.tier === 2)).toBe(true);
    expect(PROFESSIONS.some(p => p.name === "Воитель" || p.name === "Рыцарь")).toBe(false);
    for (const p of PROFESSIONS) expect(GLYPHS[p.name], p.name).toBeDefined();
    expect(new Set(PROFESSIONS.map(p => GLYPHS[p.name])).size).toBe(PROFESSIONS.length);
    expect(Object.keys(GLYPHS).every(n => PROFESSIONS.some(p => p.name === n))).toBe(true);
  });

  it("knows the other Russian names of a profession", () => {
    expect(findClass("Темный Танцор")?.name).toBe("Танцор Смерти");
    expect(findClass("Наемный Убийца")?.name).toBe("Странник Бездны");
    expect(findClass("Спектрал")?.en).toBe("Phantom Summoner");
  });

  it("finds a class by its Russian or English name, any case, ё or е", () => {
    expect(findClass("Гладиатор")?.role).toBe("melee");
    expect(findClass("bishop")?.name).toBe("Епископ");
    expect(findClass("Темный Рыцарь")?.name).toBe("Тёмный Рыцарь");
    expect(findClass("Нет такого")).toBeUndefined();
    expect(findClass(null)).toBeUndefined();
  });
});

describe("strength order", () => {
  it("puts the highest main level first, then more and higher subclasses, empty last", () => {
    const list = [
      ch("Empty", null, null),
      ch("Low", "Епископ", 40),
      ch("TopTwoSubs", "Гладиатор", 76, [["Тиран", 60], ["Епископ", 50]]),
      ch("TopOneSub", "Паладин", 76, [["Колдун", 75]]),
      ch("TopTwoSubsHigher", "Стрелок", 76, [["Тиран", 70], ["Епископ", 50]]),
    ];
    expect([...list].sort(compareStrength).map(m => m.name)).toEqual(["TopTwoSubsHigher", "TopTwoSubs", "TopOneSub", "Low", "Empty"]);
  });

  it("counts roles of known classes only", () => {
    const party = [ch("a", "Епископ", 70), ch("b", "Мудрец Евы", 70), ch("c", "Паладин", 70), ch("d", "Свой класс", 70), ch("e", null, null)];
    expect(roleCounts(party)).toEqual({ healer: 2, tank: 1 });
    expect(hasCharacter(party[4])).toBe(false);
    expect(hasCharacter(ch("x", null, 20))).toBe(true);
  });
});
