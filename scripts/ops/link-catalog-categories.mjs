// Привязка строк каталога к категориям игры по датасету lu4db-parser.
//   node scripts/ops/link-catalog-categories.mjs --container supabase_db_dkp
// Идемпотентно: обновляет только строки без категории. Трогает только ту базу, которую укажешь.
import fs from "node:fs";
import path from "node:path";
import cp from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const SRC = path.join(ROOT, "..", "lu4db-parser", "out", "items.json");
const GAME = process.env.CATALOG_GAME || "lu4";
const container = (() => {
  const i = process.argv.indexOf("--container");
  return i > -1 ? process.argv[i + 1] : "supabase_db_dkp";
})();

if (!fs.existsSync(SRC)) {
  console.error(`нет источника: ${SRC}`);
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(SRC, "utf8"));
const items = Array.isArray(raw) ? raw : raw.items;

const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
const rows = items.filter((i) => i.id && (i.sectionTitle || i.section));
console.log("предметов в датасете:", rows.length);

const apply = (sql) => {
  const r = cp.spawnSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], {
    input: sql,
    encoding: "utf8",
  });
  if (r.status !== 0) console.error(r.stderr?.split(/\r?\n/).slice(0, 4).join("\n"));
  return r.status === 0;
};

// ключ источника ставится из lu4_item_stats во втором шаге одним UPDATE
const ok = apply(`
begin;

update public.items i
   set lu4_id = s.lu4_id
  from public.lu4_item_stats s
 where s.item_id = i.id and i.server_id is null and i.lu4_id is null;

create temp table _map on commit drop as
select v.id as lu4_id, v.cat as cat
  from (values ${rows.map((r) => `(${q(r.id)}, ${q(r.sectionTitle || r.section)})`).join(",")}) as v(id, cat);

update public.items i
   set category_id = c.id
  from _map m
  join public.lu4_item_stats s on s.lu4_id = m.lu4_id
  join public.item_categories c on c.game = ${q(GAME)} and c.name = m.cat
 where i.server_id is null
   and i.category_id is null
   and s.item_id = i.id;

commit;
`);
console.log("категории проставлены:", ok);
console.log(
  "проверка:",
  cp.execSync(
    `docker exec ${container} psql -U postgres -d postgres -tAc "select 'lu4_id='||(select count(*) from items where server_id is null and lu4_id is not null)||' категория='||(select count(*) from items where server_id is null and category_id is not null)||' из '||(select count(*) from items where server_id is null)"`,
    { encoding: "utf8" },
  ).trim(),
);
