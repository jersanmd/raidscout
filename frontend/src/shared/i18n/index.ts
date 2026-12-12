/**
 * Interface language: English or Russian.
 *
 * English text is the key: tr("Add Boss") returns the Russian entry from ./ru when the language
 * is Russian and the key itself otherwise, so a missing translation shows English, not a blank.
 * Placeholders are written {name}: tr("{count} members added", { count }).
 *
 * The language is read once at startup (saved choice, else the browser language); switching
 * reloads the page. That keeps module-level labels (navigation, option lists) correct without
 * re-rendering anything. selfhost/tools/i18n_wrap.mjs wraps new strings after upstream merges.
 */
import { Fragment, createElement, type ReactNode } from "react";
import { ru, type Entry } from "./ru";

export type Lang = "ru" | "en";
const STORAGE_KEY = "dkp-lang";

function detect(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "ru" || saved === "en") return saved;
  } catch { /* storage blocked */ }
  const nav = typeof navigator !== "undefined" ? navigator.languages?.[0] || navigator.language || "" : "";
  return nav.toLowerCase().startsWith("ru") ? "ru" : "en";
}

export const LANG: Lang = detect();
/** Locale for dates and numbers: pass it to toLocaleString / Intl instead of "en-US". */
export const LOCALE = LANG === "ru" ? "ru-RU" : "en-US";

if (typeof document !== "undefined") document.documentElement.lang = LANG;

export function setLang(lang: Lang) {
  if (lang === LANG) return;
  try { localStorage.setItem(STORAGE_KEY, lang); } catch { /* storage blocked */ }
  window.location.reload();
}

const dict: Record<string, Entry> = LANG === "ru" ? ru : {};
const plural = new Intl.PluralRules(LOCALE);
type Vars = Record<string, unknown>;

function pick(key: string, vars?: Vars): string {
  const e = dict[key];
  if (e === undefined) return key;
  if (typeof e === "string") return e;
  const nVar = e._n ?? Object.keys(vars ?? {})[0];
  const n = Number(vars?.[nVar]);
  const form = plural.select(Number.isFinite(n) ? n : 0) as "one" | "few" | "many" | "other";
  return e[form] ?? e.many ?? e.other ?? e.one;
}

function show(v: unknown): string {
  return v == null || typeof v === "boolean" ? "" : String(v);
}

/** Translated text with {placeholders} filled in. */
export function tr(key: string, vars?: Vars): string {
  const s = pick(key, vars);
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? show(vars[k]) : m));
}

/** Like tr, for JSX children: placeholders may hold elements. */
export function trj(key: string, vars?: Vars): ReactNode {
  if (!vars || Object.values(vars).every((v) => v == null || typeof v !== "object")) return tr(key, vars);
  const parts = pick(key, vars).split(/\{(\w+)\}/);
  return createElement(Fragment, null, ...parts.map((p, i) => (i % 2 ? ((vars[p] ?? "") as ReactNode) : p)));
}
