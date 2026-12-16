// ── Attendance Records Edge Function ────────────────────────
// Returns attendance_records for given death IDs. Works around PostgREST anon filtering bug.
// Deploy: supabase functions deploy get-attendance --no-verify-jwt
// @ts-nocheck -- Deno edge function, not Node.js
import { createClient } from "npm:@supabase/supabase-js@2";
import { isClanMember, forbidden } from "../_shared/clanAccess.ts";

const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ??
  "https://www.raidscout.com,https://raidscout-staging.vercel.app,http://localhost:5173,http://localhost:3000")
  .split(",").map((o) => o.trim()).filter(Boolean);

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const allowedOrigin = (origin && ALLOWED_ORIGINS.includes(origin)) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
  };
}

Deno.serve(async (req: Request) => {
  const corsHeaders = getCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  try {
    const { death_record_ids } = await req.json();
    if (!death_record_ids || !Array.isArray(death_record_ids) || death_record_ids.length === 0) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // the kills asked about decide the clans the caller must belong to
    const { data: kills } = await supabase.from("death_records").select("server_id").in("id", death_record_ids);
    if (!kills || kills.length === 0 || !(await isClanMember(req, supabase, kills.map((k: any) => k.server_id)))) {
      return forbidden(corsHeaders);
    }

    // Paginate — PostgREST defaults to 1,000 rows max
    const allData: any[] = [];
    const PAGE_SIZE = 1000;
    let page = 0;
    while (true) {
      const { data, error } = await supabase
        .from("attendance_records")
        .select("*")
        .in("death_record_id", death_record_ids)
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);

      if (error) throw error;
      if (!data?.length) break;
      allData.push(...data);
      if (data.length < PAGE_SIZE) break;
      page++;
    }

    return new Response(JSON.stringify(allData), {
      status: 200,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err.message }),
      { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );
  }
});
