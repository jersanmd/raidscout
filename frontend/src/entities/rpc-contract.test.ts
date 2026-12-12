import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// Контракт фронт ↔ схема: имена RPC и передаваемые параметры сверяются с selfhost/db/schema.sql.
// Дрейф, найденный при первом прогоне (2026-12-11), заморожен ниже: он чинится отдельной правкой,
// а всё новое должно падать здесь.
const ROOT = process.cwd();
const SCHEMA_FILE = path.join(ROOT, "selfhost", "db", "schema.sql");
const ALLOWLIST_FILE = path.join(ROOT, "backend", "internal", "service", "allowlist.go");
const SRC_DIR = path.join(ROOT, "frontend", "src");
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");

const KNOWN_MISSING_FUNCTION = [
  "fetch_moderator_permissions",
  "seed_from_game",
  "set_death_owner_guild",
];

const KNOWN_BAD_PARAM = ["viewer_delete_death_record:p_record_id", "viewer_upsert_member:p_guild_id"];

// RPC в allowlist без вызова из фронта: сейчас пусто — всё подключено к экранам
const KNOWN_PENDING_UI: string[] = [];

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && text[i - 1] !== "\\") quoted = !quoted;
    if (quoted) continue;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function parseSchemaFunctions(sql: string): Map<string, Set<string>> {
  const fns = new Map<string, Set<string>>();
  // дамп смешанный: ранняя часть в кавычках ("public"."fn"), дописанные блоки — без них
  const re =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public|"public")\."?([A-Za-z0-9_]+)"?\s*\(([\s\S]*?)\)\s*(?:RETURNS|LANGUAGE)/gi;
  for (const m of sql.matchAll(re)) {
    const [, name, argText] = m;
    const params = new Set(fns.get(name) ?? []);
    for (const part of splitTopLevel(argText.trim())) {
      const p = part.trim();
      if (!p || /^\s*(OUT|TABLE|INOUT)\b/i.test(p)) continue;
      const named = p.match(/^"?([A-Za-z_][A-Za-z0-9_]*)"?\s+/);
      if (named) params.add(named[1]);
    }
    fns.set(name, params);
  }
  return fns;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.|\.d\.ts$/.test(entry)) out.push(full);
  }
  return out;
}

interface Call {
  file: string;
  line: number;
  name: string;
  args: string[];
}

function objectKeys(body: string): string[] {
  const keys: string[] = [];
  for (const part of splitTopLevel(body)) {
    const p = part.trim();
    if (!p || p.startsWith("...")) continue;
    const kv = p.match(/^["']?([A-Za-z_$][\w$]*)["']?\s*:/);
    if (kv) keys.push(kv[1]);
    else if (/^[A-Za-z_$][\w$]*$/.test(p)) keys.push(p);
  }
  return keys;
}

function objectAfter(text: string, from: number): string | null {
  const ws = text.slice(from).match(/^\s*/);
  const i = from + (ws?.[0].length ?? 0);
  if (text[i] !== "{") return null;
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    if (text[j] === "{") depth++;
    else if (text[j] === "}") {
      depth--;
      if (depth === 0) return text.slice(i + 1, j);
    }
  }
  return null;
}

function collectCalls(): Call[] {
  const calls: Call[] = [];
  for (const file of sourceFiles(SRC_DIR)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\.rpc\(\s*["']([A-Za-z0-9_]+)["']/g)) {
      const body = objectAfter(text, m.index + m[0].length);
      calls.push({
        file: path.relative(ROOT, file).replace(/\\/g, "/"),
        line: text.slice(0, m.index).split("\n").length,
        name: m[1],
        args: body ? objectKeys(body) : [],
      });
    }
  }
  return calls;
}

function parseAllowlist(): Set<string> {
  const go = readFileSync(ALLOWLIST_FILE, "utf8");
  return new Set([...go.matchAll(/"([A-Za-z0-9_]+)":\s*true/g)].map((m) => m[1]));
}

// объявленный срез = дамп схемы + миграции, наложенные поверх него
const declaredSql =
  readFileSync(SCHEMA_FILE, "utf8") +
  "\n" +
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .map((f) => readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"))
    .join("\n");
const fns = parseSchemaFunctions(declaredSql);
const calls = collectCalls();

describe("контракт RPC с selfhost/db/schema.sql", () => {
  it("парсер не разъехался", () => {
    // пустой разбор сделал бы все проверки ложно-зелёными
    expect(fns.size).toBeGreaterThan(150);
    expect(calls.length).toBeGreaterThan(100);
  });

  it("каждый вызов объявлен в схеме (кроме замороженного дрейфа)", () => {
    const missing = calls
      .filter((c) => !fns.has(c.name) && !KNOWN_MISSING_FUNCTION.includes(c.name))
      .map((c) => `${c.file}:${c.line} ${c.name}`);
    expect(missing).toEqual([]);
  });

  it("переданные параметры объявлены в функции (кроме замороженного дрейфа)", () => {
    const bad: string[] = [];
    for (const c of calls) {
      const declared = fns.get(c.name);
      if (!declared || declared.size === 0) continue;
      for (const key of c.args) {
        if (!declared.has(key) && !KNOWN_BAD_PARAM.includes(`${c.name}:${key}`)) {
          bad.push(`${c.file}:${c.line} ${c.name} → ${key}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("allowlist Go совпадает с тем, что зовёт фронт", () => {
    const allow = parseAllowlist();
    const called = new Set(calls.map((c) => c.name));
    expect([...called].filter((n) => !allow.has(n))).toEqual([]);
    expect([...allow].filter((n) => !called.has(n))).toEqual(KNOWN_PENDING_UI);
  });
});
