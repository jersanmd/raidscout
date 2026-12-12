import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// FSD: зависимость только вниз по слоям. Без этого гейта «раскладка по папкам» — косметика.
const SRC = path.join(process.cwd(), "frontend", "src");

const RANK: Record<string, number> = {
  shared: 0,
  entities: 1,
  features: 2,
  widgets: 3,
  pages: 4,
  app: 5,
};

const ALIAS = /^@\/([a-z]+)/;

function files(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) out.push(...files(full));
    else if (/\.(ts|tsx)$/.test(e)) out.push(full);
  }
  return out;
}

function layerOf(rel: string): string | null {
  const top = rel.split("/")[0];
  return top in RANK ? top : null;
}

describe("направление зависимостей FSD", () => {
  it("нет импортов вверх по слоям", () => {
    const bad: string[] = [];
    for (const file of files(SRC)) {
      const rel = path.relative(SRC, file).replace(/\\/g, "/");
      const from = layerOf(rel);
      if (!from) continue;
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*)["'](@\/[A-Za-z0-9_./-]+)["']/g)) {
        const to = layerOf(m[1].replace(/^@\//, ""));
        if (!to) continue;
        if (RANK[to] > RANK[from]) bad.push(`${rel}: ${from} → ${m[1]} (${to})`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("слои на месте", () => {
    for (const layer of Object.keys(RANK)) {
      expect(statSync(path.join(SRC, layer)).isDirectory(), `нет слоя ${layer}`).toBe(true);
    }
  });
});
