// @ts-nocheck -- Deno edge function, not Node.js
// The functions below read with the service key, which sees every clan. Before answering they make
// sure the caller is signed in and belongs to the clan asked about (site admins see every clan),
// so a clan's roster, kills and points are not readable by anyone who knows the clan's id.
export async function isClanMember(req: Request, admin: any, serverIds: string[]): Promise<boolean> {
  const ids = [...new Set(serverIds.filter(Boolean))];
  if (ids.length === 0) return false;
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const { data, error } = await admin.auth.getUser(token);
  const userId = data?.user?.id;
  if (error || !userId) return false;
  const { data: role } = await admin.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
  if (role) return true;
  const { data: rows } = await admin.from("server_members").select("server_id").eq("user_id", userId).in("server_id", ids);
  return new Set((rows || []).map((r: any) => r.server_id)).size === ids.length;
}

export function forbidden(corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: "Only members of this clan can see it" }), {
    status: 403, headers: { "Content-Type": "application/json", ...corsHeaders },
  });
}
