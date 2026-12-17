// Bundles the Edge Functions into self-contained files, for an edge runtime with no
// internet access. Remote imports are resolved to local copies:
//   https://deno.land/std@*/http/server.ts           -> tiny shim over the built-in Deno.serve
//   esm.sh / jsr: / npm: @supabase/supabase-js        -> the copy in node_modules
//   jsr:@supabase/functions-js/edge-runtime.d.ts      -> nothing (type-only import)
//
//   npm ci
//   node selfhost/tools/bundle_functions.mjs <out-dir>
//
// <out-dir> receives <function>/index.ts for every function in supabase/functions.
import { build } from "esbuild";
import { readdirSync, existsSync, mkdirSync } from "fs";
import { join, resolve, dirname } from "path";
import { fileURLToPath } from "url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = join(ROOT, "supabase/functions");
const NM = join(ROOT, "node_modules");
const OUT = process.argv[2];
if (!OUT) {
  console.error("usage: node selfhost/tools/bundle_functions.mjs <out-dir>");
  process.exit(2);
}

const remap = {
  name: "remap-remote-imports",
  setup(b) {
    b.onResolve({ filter: /^https:\/\/deno\.land\/std@[^/]+\/http\/server\.ts$/ }, () => ({ path: "serve", namespace: "shim" }));
    b.onResolve({ filter: /^jsr:@supabase\/functions-js\/edge-runtime\.d\.ts$/ }, () => ({ path: "empty", namespace: "shim" }));
    b.onLoad({ filter: /.*/, namespace: "shim" }, (args) => ({
      contents: args.path === "empty" ? "" : "export const serve = (handler) => Deno.serve(handler);",
      loader: "js",
    }));
    b.onResolve({ filter: /^(https:\/\/esm\.sh\/|jsr:|npm:)@supabase\/supabase-js(@[^/]+)?$/ }, () =>
      b.resolve("@supabase/supabase-js", { kind: "import-statement", resolveDir: NM }));
  },
};

let failed = 0;
for (const d of readdirSync(SRC, { withFileTypes: true })) {
  const entry = join(SRC, d.name, "index.ts");
  if (!d.isDirectory() || !existsSync(entry)) continue;
  mkdirSync(join(OUT, d.name), { recursive: true });
  try {
    await build({
      entryPoints: [entry], bundle: true, format: "esm", platform: "browser", target: "es2022",
      outfile: join(OUT, d.name, "index.ts"), plugins: [remap], logLevel: "error", nodePaths: [NM],
    });
    console.log("bundled", d.name);
  } catch (e) {
    failed++;
    console.log("FAILED", d.name, e.message.split("\n")[0]);
  }
}
process.exitCode = failed ? 1 : 0;
