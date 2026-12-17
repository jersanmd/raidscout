import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, Loader2, Trash2, Upload } from "lucide-react";
import { memberAvatarUrl, removeMemberAvatar, uploadMemberAvatar } from "@/entities/member/avatars";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import { useToast } from "@/shared/ui/ToastContext";
import { tr } from "@/shared/i18n";

interface MemberAvatarProps {
  path?: string | null;
  /** Size and shape of the picture, e.g. "w-5 h-5" */
  className?: string;
  /** Shown when the member has no avatar (or it fails to load): usually the class icon */
  fallback: ReactNode;
}

/** A member's avatar, or the fallback when there is none. The name is always shown next to it, so the picture is decorative. */
export function MemberAvatar({ path, className = "w-5 h-5", fallback }: MemberAvatarProps) {
  const url = memberAvatarUrl(path);
  const [failed, setFailed] = useState<string | null>(null);
  if (!url || failed === url) return <>{fallback}</>;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(url)}
      className={`${className} rounded-full object-cover shrink-0 bg-(--g-27272a)`}
    />
  );
}

interface ProfileAvatarProps {
  memberId: string;
  serverId: string;
  path?: string | null;
  /** The player themselves, or the clan owner or an officer (the database checks it again) */
  canEdit: boolean;
  fallback: ReactNode;
}

/** The large avatar in the profile header; with canEdit, a camera button to upload or remove it. */
export function ProfileAvatar({ memberId, serverId, path, canEdit, fallback }: ProfileAvatarProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEscapeKey(() => setMenuOpen(false), menuOpen);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["memberProfile", memberId] });
    queryClient.invalidateQueries({ queryKey: ["myMember"] });
    queryClient.invalidateQueries({ queryKey: ["members"] });
    queryClient.invalidateQueries({ queryKey: ["roster"] });
  };

  const run = async (action: () => Promise<unknown>, done: string) => {
    setMenuOpen(false);
    setBusy(true);
    try {
      await action();
      refresh();
      toast("success", done);
    } catch (err: any) {
      toast("error", err?.message ?? tr("Could not update the avatar"));
    } finally {
      setBusy(false);
    }
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // choosing the same file again fires onChange again
    if (file) run(() => uploadMemberAvatar(serverId, memberId, file, path), tr("Avatar updated"));
  };

  const onButton = () => {
    if (busy) return;
    if (path) setMenuOpen((open) => !open);
    else fileRef.current?.click();
  };

  return (
    <div className="relative shrink-0">
      <div className="w-14 h-14 rounded-full bg-(--g-27272a) flex items-center justify-center ring-2 ring-(--g-3f3f46) overflow-hidden">
        <MemberAvatar path={path} className="w-full h-full" fallback={fallback} />
        {busy && (
          <div className="absolute inset-0 rounded-full bg-black/60 flex items-center justify-center">
            <Loader2 className="w-5 h-5 text-(--g-fafafa) animate-spin" />
          </div>
        )}
      </div>
      {canEdit && (
        <>
          <button
            type="button"
            onClick={onButton}
            disabled={busy}
            className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-(--g-27272a) border border-(--g-3f3f46) text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-3f3f46) flex items-center justify-center transition disabled:opacity-50"
            title={path ? tr("Change avatar") : tr("Upload avatar")}
            aria-label={path ? tr("Change avatar") : tr("Upload avatar")}
            aria-haspopup={path ? "menu" : undefined}
            aria-expanded={path ? menuOpen : undefined}
          >
            <Camera className="w-3 h-3" />
          </button>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={onFile} />
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setMenuOpen(false)} />
              <div role="menu" className="absolute left-0 top-full mt-2 z-30 w-48 bg-(--g-18181b) border border-(--g-27272a) rounded-lg shadow-2xl overflow-hidden py-1">
                <button
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); fileRef.current?.click(); }}
                  className="w-full text-left flex items-center gap-2 px-3 py-2 text-xs text-(--g-d4d4d8) hover:bg-(--g-27272a) transition"
                >
                  <Upload className="w-3.5 h-3.5" />{tr("Upload another")}
                </button>
                <button
                  role="menuitem"
                  onClick={() => run(() => removeMemberAvatar(memberId, path), tr("Avatar removed"))}
                  className="w-full text-left flex items-center gap-2 px-3 py-2 text-xs text-red-400 hover:bg-(--g-27272a) transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />{tr("Remove avatar")}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
