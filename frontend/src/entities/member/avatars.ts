import { supabase } from "@/shared/api/client";
import { tr } from "@/shared/i18n";

// ── Member avatars (self-hosted) ────────────────────────────
// Files live in the public bucket member-avatars as <server id>/<member id>/<random>.webp|jpg;
// members.avatar_path points at the current one. Who may change it is checked in the database
// (20261219000000_member_avatars.sql): the player for themselves, the clan owner and officers for
// anyone in the clan.

const BUCKET = "member-avatars";
/** Side of the square picture that is stored, in pixels (shown at up to 64 px, twice for HiDPI). */
const AVATAR_SIZE = 256;
/** Largest picture we try to read; it is shrunk to a few dozen KB before uploading. */
const MAX_INPUT_BYTES = 15 * 1024 * 1024;

export function memberAvatarUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(tr("Could not read the picture. Choose a PNG, JPG or WebP file."))); };
    img.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** Crops the middle square of the picture and shrinks it to AVATAR_SIZE: WebP, or JPEG where the browser cannot write WebP. */
export async function prepareAvatar(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new Error(tr("Could not read the picture. Choose a PNG, JPG or WebP file."));
  if (file.size > MAX_INPUT_BYTES) throw new Error(tr("The picture is too large (up to 15 MB)."));
  const img = await loadImage(file);
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  if (!side) throw new Error(tr("Could not read the picture. Choose a PNG, JPG or WebP file."));
  const size = Math.min(AVATAR_SIZE, side);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(tr("Could not read the picture. Choose a PNG, JPG or WebP file."));
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  // JPEG has no transparency: fill with the site's dark background first
  ctx.fillStyle = "#18181b";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
  const webp = await toBlob(canvas, "image/webp", 0.85);
  if (webp && webp.type === "image/webp") return webp;
  const jpeg = await toBlob(canvas, "image/jpeg", 0.88);
  if (!jpeg) throw new Error(tr("Could not read the picture. Choose a PNG, JPG or WebP file."));
  return jpeg;
}

/** Uploads a new avatar for the member, makes it current and deletes the previous file. Returns the new path. */
export async function uploadMemberAvatar(serverId: string, memberId: string, file: File, oldPath?: string | null): Promise<string> {
  const blob = await prepareAvatar(file);
  const ext = blob.type === "image/webp" ? "webp" : "jpg";
  const path = `${serverId}/${memberId}/${crypto.randomUUID()}.${ext}`;
  const storage = supabase.storage.from(BUCKET);
  const { error: uploadError } = await storage.upload(path, blob, { contentType: blob.type, cacheControl: "31536000", upsert: false });
  if (uploadError) throw new Error(tr("Could not upload the avatar: {message}", { message: uploadError.message }));
  const { error } = await supabase.rpc("set_member_avatar", { p_member_id: memberId, p_path: path });
  if (error) {
    await storage.remove([path]);
    throw new Error(tr(error.message));
  }
  if (oldPath && oldPath !== path) await storage.remove([oldPath]); // best effort: an old file left behind is harmless
  return path;
}

/** Removes the member's avatar (back to the class icon) and deletes its file. */
export async function removeMemberAvatar(memberId: string, oldPath: string | null | undefined): Promise<void> {
  const { error } = await supabase.rpc("set_member_avatar", { p_member_id: memberId, p_path: null });
  if (error) throw new Error(tr(error.message));
  if (oldPath) await supabase.storage.from(BUCKET).remove([oldPath]);
}
