import { supabase, supabaseUrl, supabaseKey, getCurrentServerId } from "@/shared/api/client";
import { writeAuditEntry, AuditAction } from "@/entities/audit/audit";

// ── Rally Image Storage ─────────────────────────────────────

export async function uploadRallyImage(file: File): Promise<string | null> {
  try {
    const serverId = getCurrentServerId();
    if (!serverId) return null;
    const ext = file.name.split(".").pop() || "png";
    const fileName = `${serverId}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;

    const formData = new FormData();
    formData.append("file", file);

    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token ?? supabaseKey;

    const res = await fetch(
      `${supabaseUrl}/storage/v1/object/rally-images/${fileName}`,
      {
        method: "POST",
        headers: { apikey: supabaseKey, Authorization: `Bearer ${token}` },
        body: formData,
      }
    );

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      console.error("Rally image upload failed:", res.status, err);
      return null;
    }

    const { data: urlData } = supabase.storage.from("rally-images").getPublicUrl(fileName);
    return urlData.publicUrl;
  } catch (err) {
    console.error("Rally image upload error:", err);
    return null;
  }
}

/** Helper: parse rally_image_url JSON array or single URL string. */
function parseRallyImageArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [raw];
  } catch {
    return [raw];
  }
}

/** Add a rally image URL to a death record (stores as JSON array). */
export async function addRallyImageToDeath(deathRecordId: string, newUrl: string, serverId?: string | null): Promise<void> {
  const { data } = await supabase
    .from("death_records")
    .select("rally_image_url")
    .eq("id", deathRecordId)
    .single();
  const existing: string[] = parseRallyImageArray((data as any)?.rally_image_url);
  existing.push(newUrl);
  const { error } = await supabase
    .from("death_records")
    .update({ rally_image_url: JSON.stringify(existing) })
    .eq("id", deathRecordId);
  if (error) console.error("Failed to add rally image:", error);
  else {
    // No caller passed serverId, so this audit never actually fired — the
    // action was declared, labelled and filterable but had zero rows. Fall back
    // to the ambient server the way the remove path below already does.
    const sid = serverId ?? getCurrentServerId();
    if (sid) writeAuditEntry({ action: AuditAction.RALLY_IMAGE_ADD, server_id: sid, target_id: deathRecordId });
  }
}

/** Remove a rally image URL from a death record. */
export async function removeRallyImageFromDeath(deathRecordId: string, urlToRemove: string): Promise<void> {
  const { data } = await supabase
    .from("death_records")
    .select("rally_image_url")
    .eq("id", deathRecordId)
    .single();
  const existing: string[] = parseRallyImageArray((data as any)?.rally_image_url);
  const filtered = existing.filter(u => u !== urlToRemove);
  const { error } = await supabase
    .from("death_records")
    .update({ rally_image_url: filtered.length > 0 ? JSON.stringify(filtered) : null })
    .eq("id", deathRecordId);
  if (error) console.error("Failed to remove rally image:", error);
  else {
    const sid = getCurrentServerId();
    if (sid) writeAuditEntry({ action: AuditAction.RALLY_IMAGE_DELETE, server_id: sid, target_id: deathRecordId });
  }

  // Also delete from storage
  try {
    const urlObj = new URL(urlToRemove);
    const path = urlObj.pathname.split("/rally-images/")[1];
    if (path) await supabase.storage.from("rally-images").remove([decodeURIComponent(path)]);
  } catch {}
}

/** Fetch rally image URLs for a death record. Returns array of URLs. */
export async function fetchDeathRallyImages(deathRecordId: string): Promise<string[]> {
  const { data } = await supabase
    .from("death_records")
    .select("rally_image_url")
    .eq("id", deathRecordId)
    .single();
  return parseRallyImageArray((data as any)?.rally_image_url);
}

// ── Scan Results Persistence ────────────────────────────────

import type { ScanResults } from "@/shared/types";

/** Save AI scan results to a death record */
export async function saveDeathScanResults(deathRecordId: string, results: ScanResults, serverId?: string | null): Promise<void> {
  const { error } = await supabase
    .from("death_records")
    .update({ scan_results: results })
    .eq("id", deathRecordId);
  if (error) console.error("Failed to save scan results:", error);
  else if (serverId) writeAuditEntry({ action: AuditAction.RALLY_SCAN_SAVE, server_id: serverId, target_id: deathRecordId });
}

/** Load AI scan results from a death record */
export async function fetchDeathScanResults(deathRecordId: string): Promise<ScanResults | null> {
  const { data } = await supabase
    .from("death_records")
    .select("scan_results")
    .eq("id", deathRecordId)
    .single();
  return (data as any)?.scan_results ?? null;
}

/** Save AI scan results to an activity instance */
export async function saveActivityScanResults(instanceId: string, results: ScanResults): Promise<void> {
  const { error } = await supabase
    .from("activity_instances")
    .update({ scan_results: results })
    .eq("id", instanceId);
  if (error) console.error("Failed to save activity scan results:", error);
}

/** Load AI scan results from an activity instance */
export async function fetchActivityScanResults(instanceId: string): Promise<ScanResults | null> {
  const { data } = await supabase
    .from("activity_instances")
    .select("scan_results")
    .eq("id", instanceId)
    .single();
  return (data as any)?.scan_results ?? null;
}
