import { supabase } from "@/shared/api/client";
import { tr } from "@/shared/i18n";

// ── Self check-in by code ───────────────────────────────────
// Officers open a short-lived code for a boss kill; players enter it on the site, with a
// screenshot when the officer asks for one, to be added to that kill's attendance. All logic
// lives in the RPCs of migrations 20261207000000_checkin_codes.sql,
// 20261208000000_checkin_screenshots_multiplier.sql, 20261209000000_activity_checkin.sql,
// 20261212000000_checkin_custom_code.sql, 20261213000000_checkin_open_list.sql and
// 20261214000000_checkin_target.sql.

const SCREENSHOT_BUCKET = "checkin-screenshots";

export interface CheckinSession {
  session_id: string;
  code: string;
  expires_at: string;
  require_screenshot: boolean;
}

export interface CheckinAttendee {
  attendance_id: string;
  member_id: string;
  name: string;
  by_code: boolean;
  at: string;
  /** Storage path of the player's screenshot, if any */
  screenshot: string | null;
  /** The player's points multiplier when they were marked */
  multiplier: number;
}

export interface CheckinStatus {
  session_id: string | null;
  code: string | null;
  expires_at: string | null;
  require_screenshot: boolean | null;
  server_time: string;
  attendees: CheckinAttendee[];
}

export type CheckinResultStatus =
  | "ok" | "already" | "screenshot_required" | "bad_screenshot"
  | "invalid_code" | "not_linked" | "too_many_tries"
  /** the code is for another open check-in than the one the player chose (boss in `boss`) */
  | "other_target";

export interface CheckinResult {
  status: CheckinResultStatus;
  /** What the code was for: a boss kill or a held activity (siege, event) */
  kind?: "boss" | "activity";
  boss?: string;
  member?: string;
  death_time?: string;
  multiplier?: number;
  /** DKP credited for this kill, when DKP is enabled */
  dkp?: number | null;
}

/** A refused code (wrong format, or used by another open check-in) comes back translated. */
function openError(error: { message: string; hint?: string | null }): Error {
  return error.hint?.startsWith("checkin_code_") ? new Error(tr(error.message)) : (error as Error);
}

/** code: the officer's own code (4-12 Latin letters or digits); empty for a random one. */
export async function openCheckin(deathRecordId: string, minutes = 5, requireScreenshot = false, code = ""): Promise<CheckinSession> {
  const { data, error } = await supabase.rpc("open_checkin", {
    p_death_record_id: deathRecordId,
    p_minutes: minutes,
    p_require_screenshot: requireScreenshot,
    p_code: code.trim() || null,
  });
  if (error) throw openError(error);
  const row = Array.isArray(data) ? data[0] : data;
  return row as CheckinSession;
}

export async function closeCheckin(deathRecordId: string): Promise<void> {
  const { error } = await supabase.rpc("close_checkin", { p_death_record_id: deathRecordId });
  if (error) throw error;
}

export async function getCheckinStatus(deathRecordId: string): Promise<CheckinStatus> {
  const { data, error } = await supabase.rpc("get_checkin_status", { p_death_record_id: deathRecordId });
  if (error) throw error;
  return data as CheckinStatus;
}

// Activities (sieges, events): the same window, for one held activity
export async function openActivityCheckin(activityInstanceId: string, minutes = 5, requireScreenshot = false, code = ""): Promise<CheckinSession> {
  const { data, error } = await supabase.rpc("open_activity_checkin", {
    p_activity_instance_id: activityInstanceId,
    p_minutes: minutes,
    p_require_screenshot: requireScreenshot,
    p_code: code.trim() || null,
  });
  if (error) throw openError(error);
  const row = Array.isArray(data) ? data[0] : data;
  return row as CheckinSession;
}

export async function closeActivityCheckin(activityInstanceId: string): Promise<void> {
  const { error } = await supabase.rpc("close_activity_checkin", { p_activity_instance_id: activityInstanceId });
  if (error) throw error;
}

export async function getActivityCheckinStatus(activityInstanceId: string): Promise<CheckinStatus> {
  const { data, error } = await supabase.rpc("get_activity_checkin_status", { p_activity_instance_id: activityInstanceId });
  if (error) throw error;
  return data as CheckinStatus;
}

/** target: the kill or activity run the player chose (on its card); the code must be its own. */
export async function checkinWithCode(code: string, screenshotPath?: string | null, target?: string | null): Promise<CheckinResult> {
  const { data, error } = await supabase.rpc("checkin_with_code", {
    p_code: code,
    p_screenshot: screenshotPath ?? null,
    p_target: target ?? null,
  });
  if (error) throw error;
  return data as CheckinResult;
}

/** A check-in open right now in the player's clan, as a player sees it (without the code). */
export interface OpenCheckin {
  kind: "boss" | "activity";
  /** death_record_id or activity_instance_id */
  target_id: string;
  boss_id: string | null;
  activity_id: string | null;
  name: string;
  expires_at: string;
  require_screenshot: boolean;
  /** the player is on that attendance already */
  checked_in: boolean;
}

export interface OpenCheckins {
  /** the user has a claimed character on the server (otherwise items is empty) */
  linked: boolean;
  items: OpenCheckin[];
  /** server clock minus this browser's clock, for countdowns */
  skew: number;
}

export async function getOpenCheckins(serverId: string): Promise<OpenCheckins> {
  const { data, error } = await supabase.rpc("get_open_checkins", { p_server_id: serverId });
  if (error) throw error;
  const d = data as { linked: boolean; server_time: string; items: OpenCheckin[] };
  return { linked: d.linked, items: d.items ?? [], skew: new Date(d.server_time).getTime() - Date.now() };
}

/** Shrinks a screenshot to at most 1920 px on the long side as JPEG, so uploads stay small. */
async function shrinkImage(file: Blob): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return jpeg && (jpeg.size < file.size || !/^image\/(png|jpeg|webp)$/.test(file.type)) ? jpeg : file;
  } catch {
    return file;
  }
}

/** Uploads a check-in screenshot into the player's own folder; returns its storage path. */
export async function uploadCheckinScreenshot(file: Blob): Promise<string> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.user) throw new Error(tr("Not authenticated"));
  const blob = await shrinkImage(file);
  const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
  const path = `${session.user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await supabase.storage.from(SCREENSHOT_BUCKET)
    .upload(path, blob, { contentType: blob.type || "image/jpeg", upsert: false });
  if (error) throw error;
  return path;
}

/** Removes an upload that did not end up on attendance (storage keeps attached ones). */
export async function deleteCheckinScreenshot(path: string): Promise<void> {
  await supabase.storage.from(SCREENSHOT_BUCKET).remove([path]);
}

/** Short-lived links to view screenshots, keyed by storage path. */
export async function getCheckinScreenshotUrls(paths: string[]): Promise<Record<string, string>> {
  if (!paths.length) return {};
  const { data, error } = await supabase.storage.from(SCREENSHOT_BUCKET).createSignedUrls(paths, 3600);
  if (error) throw error;
  const urls: Record<string, string> = {};
  for (const d of data ?? []) if (d.path && d.signedUrl) urls[d.path] = d.signedUrl;
  return urls;
}

/** Officer sets a player's points multiplier (e.g. 1 for a constant party, 0.5 for solo). */
export async function setMemberMultiplier(memberId: string, multiplier: number): Promise<void> {
  const { error } = await supabase.rpc("set_member_multiplier", {
    p_member_id: memberId,
    p_multiplier: multiplier,
  });
  if (error) throw error;
}

/** Multipliers offered on the Members page (plus the clan's solo and constant party values). */
export const MULTIPLIER_CHOICES = [2, 1.5, 1, 0.75, 0.5, 0.25, 0];

/** The clan's multipliers for players without a party and in a constant party (servers.solo_multiplier,
 *  servers.party_multiplier; Server Settings → DKP). Migration 20261224000000_party_solo_multipliers.sql */
export interface PartyMultipliers { solo: number; party: number }
export const DEFAULT_PARTY_MULTIPLIERS: PartyMultipliers = { solo: 0.5, party: 1 };

export async function fetchPartyMultipliers(serverId: string): Promise<PartyMultipliers> {
  const { data, error } = await supabase.from("servers").select("solo_multiplier, party_multiplier" as any).eq("id", serverId).maybeSingle();
  if (error || !data) return DEFAULT_PARTY_MULTIPLIERS;
  const d = data as any;
  return { solo: Number(d.solo_multiplier ?? 0.5), party: Number(d.party_multiplier ?? 1) };
}

/** Sets both values and moves members that had the old ones; returns how many were moved. */
export async function setPartyMultipliers(serverId: string, solo: number, party: number): Promise<number> {
  const { data, error } = await supabase.rpc("set_party_multipliers" as any, { p_server_id: serverId, p_solo: solo, p_party: party } as any);
  if (error) throw error;
  return Number(data ?? 0);
}

export function multiplierLabel(value: number, presets: PartyMultipliers = DEFAULT_PARTY_MULTIPLIERS): string {
  if (value === presets.party) return tr("×{value} party", { value });
  if (value === presets.solo) return tr("×{value} solo", { value });
  return `×${value}`;
}
