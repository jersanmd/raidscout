// Wraps user-visible English strings of the React app in tr()/trj() from "@/i18n", so the
// interface can be shown in Russian. English text is the key; translations live in
// src/i18n/ru.ts. Safe to re-run after merging upstream changes: strings already inside
// tr()/trj() are left alone.
//
//   node selfhost/tools/i18n_wrap.mjs --dry          list what would be wrapped
//   node selfhost/tools/i18n_wrap.mjs --write        rewrite the files
//   node selfhost/tools/i18n_wrap.mjs --keys out.json  collect every tr/trj key in src
//
// Pass 1, JSX: text between tags, merged with simple {expressions} into one template
// ("Showing {count} of {total}"), and string values of UI attributes (placeholder, title...).
// Pass 2, code: string literals in UI positions (toast/setError arguments, label/title/message
// properties, JSX expressions) and sentence-like strings elsewhere; "en-US" passed to
// toLocale*String / Intl becomes LOCALE.
import ts from "typescript";
import { readFileSync, writeFileSync, readdirSync, statSync } from "fs";
import { join, relative, resolve, dirname } from "path";
import { fileURLToPath } from "url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = join(ROOT, "frontend", "src");
const MODE = process.argv[2] || "--dry";

// Not translated: SaaS-only pages hidden in self-hosted mode, the platform admin panel,
// the upstream changelog, tests, and the i18n module itself.
const SKIP = [
  /\.test\.tsx?$/, /test-setup\.ts$/, /\.d\.ts$/, /^i18n\//,
  /^lib\/constants\.ts$/,   // game data: boss names and schedules
  /^components\/LanguageSwitcher\.tsx$/,
  /^pages\/(AdminPanelView|LandingPage|TermsOfService|PrivacyPolicy|RefundPolicy|BillingView|ChangelogView)\.tsx$/,
  /^components\/(PayPalSubscribeButton|PaymentSuccessModal|AdminGamesTab)\.tsx$/,
];

const UI_ATTRS = new Set([
  "placeholder", "title", "alt", "aria-label", "label", "description", "subtitle", "message",
  "tooltip", "hint", "heading", "header", "text", "emptyText", "emptyMessage", "helperText",
  "confirmText", "confirmLabel", "cancelText", "cancelLabel", "buttonText", "submitLabel",
  "actionLabel", "loadingText", "caption", "detail", "badge", "page",
]);
const UI_KEYS = new Set([
  "label", "title", "message", "description", "desc", "subtitle", "placeholder", "text", "tooltip",
  "hint", "header", "heading", "emptyText", "emptyMessage", "abbr", "detail", "details", "caption",
  "body", "confirmText", "confirmLabel", "cancelText", "cancelLabel", "buttonText", "actionLabel",
  "successMessage", "errorMessage", "helpText", "shortLabel", "longLabel", "sublabel", "subLabel",
  "tip", "warning", "info", "cta", "section",
]);
// Other property names that hold display text. Everything else (name, guildName, Authorization,
// category...) may be data written to the database or compared in code, so it is left alone.
const UI_KEY_SUFFIX = /(Label|Title|Text|Message|Description|Heading|Caption|Subtitle|Tooltip|Hint)$/;
const UI_FUNC = /^(toast|showToast|addToast|pushToast|notify|alert|confirm|prompt|set\w*(Error|Message|Msg|Success|Status|Notice|Info|Warning|Feedback|Text|Label|Title|Hint|Toast|Err))$/;
const NO_TEXT_TAGS = new Set(["code", "pre", "kbd", "style", "script", "samp"]);
const WRAPPERS = new Set(["tr", "trj"]);

const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", mdash: "—",
  ndash: "–", rarr: "→", larr: "←", hellip: "…", middot: "·", times: "×",
  bull: "•", copy: "©", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
  uarr: "↑", darr: "↓", check: "✓" };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}
const lit = (s) => JSON.stringify(s).replace(/ /g, "\\u00a0");
const hasLetters = (s) => /[A-Za-z]/.test(s);
// Identifiers, keys, paths, class lists: never user text.
function idLike(s) {
  const x = s.trim();
  return !x || /^[A-Za-z0-9]+([_\-./:#][A-Za-z0-9]+)+$/.test(x) || /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(x) ||
    /:\/\//.test(x) || /^[\/#.@]\S*$/.test(x) || /^[a-z0-9_-]+$/.test(x) && x.includes("_") ||
    x.split(/\s+/).every((t) => /^[a-z!:\/-]*[a-z0-9]-[\w\-\[\]#.\/%:]+$/.test(t)); // Tailwind class list
}
const DATE_FMT = /^[\sMdyYHhmsaAEoLQqTXxZz:,.\/\-'"]+$/;
function looksLikeText(s) {
  return hasLetters(s) && !idLike(s) && (/\s/.test(s.trim()) || /^[^A-Za-z]*[A-Z]/.test(s)) && !DATE_FMT.test(s);
}
function sentenceLike(s) {
  const x = s.trim();
  if (!hasLetters(x) || idLike(x) || DATE_FMT.test(x) || x.length > 500) return false;
  if (!/\s/.test(x) || !/[a-z]/.test(x)) return false;
  if (/[_{};=<>`\\]|--|\$\{/.test(x)) return false;
  if (/^[a-z]/.test(x.replace(/^[^A-Za-z]+/, ""))) return false;   // starts lowercase: class list, sql
  if (/\b(select|from|where|insert|update)\b.*,/.test(x)) return false;
  return true;
}

// JSX text, as React renders it: lines trimmed and joined with single spaces.
function cleanJsxText(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  let last = 0;
  for (let i = 0; i < lines.length; i++) if (/[^ \t]/.test(lines[i])) last = i;
  let out = "";
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i].replace(/\t/g, " ");
    if (i !== 0) l = l.replace(/^ +/, "");
    if (i !== lines.length - 1) l = l.replace(/ +$/, "");
    if (l) { if (i !== last) l += " "; out += l; }
  }
  return out;
}

function containsJsx(node) {
  let found = false;
  const visit = (n) => {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) { found = true; return; }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}
function calleeName(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return "";
}
function isWrapperCall(n) { return ts.isCallExpression(n) && WRAPPERS.has(calleeName(n.expression)) && ts.isIdentifier(n.expression); }
function insideWrapper(node) {
  for (let p = node.parent; p; p = p.parent) if (isWrapperCall(p)) return true;
  return false;
}
function tagName(el) {
  const open = ts.isJsxElement(el) ? el.openingElement : null;
  return open ? open.tagName.getText() : "";
}

// An {expression} that can become a placeholder inside a sentence.
function inlineExpr(e) {
  if (!e || containsJsx(e)) return false;
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return false;
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e)) return false;
  if (isWrapperCall(e)) return false;
  return true;
}
function placeholderName(e, used) {
  let base = "v";
  let x = e;
  for (;;) {
    if (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x) || ts.isAsExpression(x)) x = x.expression;
    else if (ts.isBinaryExpression(x) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(x.operatorToken.kind)) x = x.left;
    else if (ts.isCallExpression(x) && /^(toLocaleString|toFixed|toString|String|Number|round|floor|ceil|abs|max|min)$/.test(calleeName(x.expression))) {
      // n.toFixed(1) -> n; String(n) / Math.round(n) -> n
      if (ts.isPropertyAccessExpression(x.expression) && !/^Math$/.test(x.expression.expression.getText())) x = x.expression.expression;
      else if (x.arguments[0]) x = x.arguments[0];
      else break;
    }
    else break;
  }
  if (ts.isIdentifier(x)) base = x.text;
  else if (ts.isCallExpression(x)) base = calleeName(x.expression);
  else if (ts.isPropertyAccessExpression(x)) base = x.name.text;
  if (!/^[A-Za-z_]\w*$/.test(base)) base = "v";
  let name = base, i = 2;
  if (base === "v") { name = "v1"; }
  while (used.has(name)) name = (base === "v" ? "v" : base) + i++;
  used.add(name);
  return name;
}
function varsObject(vars) {
  return "{ " + vars.map(([n, src]) => (src === n ? n : `${n}: ${src}`)).join(", ") + " }";
}

// ---------- pass 1: JSX ----------
function pass1(sf, edits, found, rel) {
  const visit = (node) => {
    if ((ts.isJsxElement(node) || ts.isJsxFragment(node)) && !NO_TEXT_TAGS.has(tagName(node))) {
      processChildren(node.children);
    }
    if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
      const name = node.name.getText();
      const text = decodeEntities(node.initializer.text);
      if (UI_ATTRS.has(name) && hasLetters(text) && !idLike(text)) {
        edits.push([node.initializer.getStart(sf), node.initializer.getEnd(), `{tr(${lit(text)})}`]);
        found.push({ file: rel, line: line(sf, node), kind: "attr", key: text });
      }
    }
    ts.forEachChild(node, visit);
  };
  const processChildren = (children) => {
    let run = [];
    const flush = () => { if (run.length) emitRun(run); run = []; };
    for (const c of children) {
      if (ts.isJsxText(c)) run.push(c);
      else if (ts.isJsxExpression(c) && c.expression && inlineExpr(c.expression)) run.push(c);
      else flush();
    }
    flush();
  };
  const emitRun = (run) => {
    let tpl = "";
    const vars = [];
    const used = new Set();
    for (const c of run) {
      if (ts.isJsxText(c)) tpl += decodeEntities(cleanJsxText(sf.text.slice(c.pos, c.end)));
      else {
        const e = c.expression;
        if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) tpl += e.text;
        else {
          const name = placeholderName(e, used);
          vars.push([name, e.getText(sf)]);
          tpl += `{${name}}`;
        }
      }
    }
    const textOnly = tpl.replace(/\{\w+\}/g, "");
    if (!hasLetters(textOnly)) return;
    if (tpl.trim() === "confirm") return;   // the word the user must type to confirm a reset
    if (!vars.length && (idLike(textOnly) && !/^[A-Z][a-z]+(-[a-z]+)+$/.test(textOnly.trim()))) return; // "Check-in" is text
    if (/[{}]/.test(textOnly)) return;   // literal braces: leave alone
    const lead = /^\s/.test(tpl), trail = /\s$/.test(tpl);
    const key = tpl.trim();
    const call = vars.length ? `trj(${lit(key)}, ${varsObject(vars)})` : `tr(${lit(key)})`;
    // JSX children have no trivia between them: pos..end of the run is its exact source.
    const start = run[0].pos, end = run[run.length - 1].end;
    edits.push([start, end,`${lead ? '{" "}' : ""}{${call}}${trail ? '{" "}' : ""}`]);
    found.push({ file: rel, line: line(sf, run[0]), kind: vars.length ? "jsx-tpl" : "jsx", key });
  };
  visit(sf);
}

// ---------- pass 2: code strings ----------
function stringContext(node) {
  const ctx = stringContextRaw(node);
  // Arrays of strings are usually option values stored in the database (boss categories):
  // translate those where they are displayed, not where they are defined.
  if (ctx && ctx !== "ui" && ctx !== "uikey") {
    for (let p = node.parent; p && !ts.isStatement(p); p = p.parent) {
      if (ts.isArrayLiteralExpression(p)) return null;
      if (ts.isPropertyAssignment(p) || ts.isCallExpression(p) || ts.isNewExpression(p)) break;
    }
  }
  return ctx;
}
function stringContextRaw(node) {
  let cur = node;
  for (;;) {
    const p = cur.parent;
    if (!p) return null;
    if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p) ||
        (ts.isSatisfiesExpression && ts.isSatisfiesExpression(p)) || ts.isTypeAssertionExpression(p)) { cur = p; continue; }
    if (ts.isConditionalExpression(p)) { if (p.condition === cur) return null; cur = p; continue; }
    if (ts.isBinaryExpression(p)) {
      const k = p.operatorToken.kind;
      if (k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) { cur = p; continue; }
      if (k === ts.SyntaxKind.AmpersandAmpersandToken) { if (p.left === cur) return null; cur = p; continue; }
      if (k === ts.SyntaxKind.PlusToken) { cur = p; continue; }
      if (k === ts.SyntaxKind.EqualsToken) return p.left === cur ? null : "other";
      return null;
    }
    if (ts.isArrayLiteralExpression(p)) { cur = p; continue; }
    if (ts.isJsxExpression(p)) {
      const gp = p.parent;
      if (ts.isJsxAttribute(gp)) return UI_ATTRS.has(gp.name.getText()) ? "ui" : null;
      if (ts.isJsxElement(gp) || ts.isJsxFragment(gp)) return NO_TEXT_TAGS.has(tagName(gp)) ? null : "ui";
      return null;
    }
    if (ts.isPropertyAssignment(p)) {
      if (p.name === cur) return null;
      const key = p.name.getText().replace(/^["']|["']$/g, "");
      const obj = p.parent;
      if (obj && obj.parent && isWrapperCall(obj.parent) && obj.parent.arguments[1] === obj) return "ui";
      return UI_KEYS.has(key) || UI_KEY_SUFFIX.test(key) ? "uikey" : null;
    }
    if (ts.isCallExpression(p)) {
      if (p.expression === cur) return null;
      if (isWrapperCall(p)) return null;
      return UI_FUNC.test(calleeName(p.expression)) ? "uifunc" : null;
    }
    if (ts.isNewExpression(p)) return /Error$/.test(calleeName(p.expression)) ? "error" : null;
    if (ts.isReturnStatement(p) || ts.isArrowFunction(p) || ts.isThrowStatement(p)) return "other";
    if (ts.isVariableDeclaration(p)) return p.initializer === cur ? "other" : null;
    if (ts.isPropertyDeclaration(p)) return "other";
    return null;
  }
}
function shouldWrap(ctx, text) {
  if (!ctx) return false;
  if (DATE_FMT.test(text)) return false;
  if (/^(s|es|ies|en|ren|confirm)$/.test(text)) return false;   // plural endings; typed confirmation word
  if (ctx === "ui" || ctx === "uikey") return hasLetters(text) && !idLike(text);
  if (ctx === "uifunc") return looksLikeText(text);
  return sentenceLike(text);
}
function pass2(sf, edits, found, rel) {
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (isWrapperCall(node)) {
      // keys and vars of existing calls: only strings inside the vars object
      if (node.arguments[1]) ts.forEachChild(node.arguments[1], visit);
      return;
    }
    // `"en-US" /* fixed: ... */` marks a locale whose output is parsed, not shown: keep it.
    if (ts.isStringLiteral(node) && node.text === "en-US" && /^\s*\/\*\s*fixed\b/.test(sf.text.slice(node.getEnd(), node.getEnd() + 40))) return;
    if (ts.isStringLiteral(node) && ts.isCallExpression(node.parent) && node.text === "en-US") {
      const cn = calleeName(node.parent.expression);
      if (/^toLocale(Date|Time)?String$/.test(cn)) { edits.push([node.getStart(sf), node.getEnd(), "LOCALE"]); found.push({ file: rel, line: line(sf, node), kind: "locale", key: "en-US" }); return; }
    }
    if (ts.isStringLiteral(node) && ts.isNewExpression(node.parent) && node.text === "en-US" && /^Intl\./.test(node.parent.expression.getText(sf))) {
      edits.push([node.getStart(sf), node.getEnd(), "LOCALE"]); found.push({ file: rel, line: line(sf, node), kind: "locale", key: "en-US" }); return;
    }
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !ts.isJsxAttribute(node.parent)) {
      const ctx = stringContext(node);
      if (shouldWrap(ctx, node.text)) {
        edits.push([node.getStart(sf), node.getEnd(), `tr(${lit(node.text)})`]);
        found.push({ file: rel, line: line(sf, node), kind: "str:" + ctx, key: node.text });
      }
      return;
    }
    if (ts.isTemplateExpression(node)) {
      const ctx = stringContext(node);
      if (ctx) {
        const used = new Set();
        const vars = [];
        let tpl = node.head.text;
        for (const span of node.templateSpans) {
          const name = placeholderName(span.expression, used);
          vars.push([name, span.expression.getText(sf)]);
          tpl += `{${name}}` + span.literal.text;
        }
        const probe = tpl.replace(/\{\w+\}/g, "X");
        if (!/[{}]/.test(tpl.replace(/\{\w+\}/g, "")) && shouldWrap(ctx, probe) && hasLetters(tpl.replace(/\{\w+\}/g, ""))) {
          edits.push([node.getStart(sf), node.getEnd(), `tr(${lit(tpl)}, ${varsObject(vars)})`]);
          found.push({ file: rel, line: line(sf, node), kind: "tpl:" + ctx, key: tpl });
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function line(sf, node) { return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1; }
function apply(text, edits) {
  edits.sort((a, b) => b[0] - a[0]);
  let prevStart = Infinity;
  for (const [s, e, r] of edits) {
    if (e > prevStart) continue;   // overlapping edit: keep the outer one already applied
    text = text.slice(0, s) + r + text.slice(e);
    prevStart = s;
  }
  return text;
}
function ensureImport(text, sf) {
  const need = ["tr", "trj", "LOCALE"].filter((n) => new RegExp(n === "LOCALE" ? "\\bLOCALE\\b" : `\\b${n}\\(`).test(text));
  if (!need.length) return text;
  const re = /^import \{([^}]*)\} from "@\/i18n";$/m;
  const m = text.match(re);
  if (m) {
    const have = new Set(m[1].split(",").map((s) => s.trim()).filter(Boolean));
    need.forEach((n) => have.add(n));
    return text.replace(re, `import { ${[...have].join(", ")} } from "@/i18n";`);
  }
  const imports = [...text.matchAll(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm)];
  const stmt = `import { ${need.join(", ")} } from "@/i18n";\n`;
  if (!imports.length) return stmt + text;
  const last = imports[imports.length - 1];
  const at = last.index + last[0].length;
  return text.slice(0, at) + "\n" + stmt.trimEnd() + text.slice(at);
}

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mts)$/.test(f)) out.push(p);
  }
  return out;
}
const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

if (MODE === "--keys") {
  const keys = new Map();
  for (const file of walk(SRC)) {
    const rel = relative(SRC, file).replace(/\\/g, "/");
    if (SKIP.some((r) => r.test(rel))) continue;
    const sf = parse(file, readFileSync(file, "utf8"));
    const visit = (n) => {
      if (isWrapperCall(n) && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
        const k = n.arguments[0].text;
        if (!keys.has(k)) keys.set(k, `${rel}:${line(sf, n)}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  const out = process.argv[3] || "i18n-keys.json";
  writeFileSync(out, JSON.stringify(Object.fromEntries(keys), null, 1));
  console.log(`${keys.size} keys -> ${out}`);
  process.exit(0);
}

const all = [];
let changed = 0;
for (const file of walk(SRC)) {
  const rel = relative(SRC, file).replace(/\\/g, "/");
  if (SKIP.some((r) => r.test(rel))) continue;
  let text = readFileSync(file, "utf8");
  const orig = text;
  const found = [];
  if (file.endsWith(".tsx")) {
    const edits = [];
    pass1(parse(file, text), edits, found, rel);
    text = apply(text, edits);
  }
  const edits2 = [];
  pass2(parse(file, text), edits2, found, rel);
  text = apply(text, edits2);
  if (text !== orig) {
    text = ensureImport(text, parse(file, text));
    changed++;
    if (MODE === "--write") writeFileSync(file, text);
  }
  all.push(...found);
}
const byKind = {};
for (const f of all) byKind[f.kind] = (byKind[f.kind] || 0) + 1;
console.log(`files changed: ${changed}`);
console.log("by kind:", byKind);
console.log("unique keys:", new Set(all.filter((f) => f.kind !== "locale").map((f) => f.key)).size);
if (MODE === "--dry" && process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(all, null, 1));
