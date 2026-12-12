import { useState } from "react";
import { Check, Copy, KeyRound } from "lucide-react";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import { tr } from "@/shared/i18n";

interface TempPasswordDialogProps {
  /** Account the password was issued for; the dialog is closed while null. */
  email: string | null;
  password: string;
  onClose: () => void;
}

/** Shows a temporary password once, right after the clan owner reset a player's password. */
export function TempPasswordDialog({ email, password, onClose }: TempPasswordDialogProps) {
  const [copied, setCopied] = useState(false);
  useEscapeKey(onClose, email !== null);
  if (email === null) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard access (an http page, a denied permission): the password stays selectable.
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-labelledby="temp-password-title" className="relative bg-[#18181b] border border-[#27272a] rounded-xl w-full max-w-sm shadow-lg p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-full bg-[#27272a] flex items-center justify-center shrink-0 ring-1 ring-[#27272a]">
            <KeyRound className="w-5 h-5 text-[#a1a1aa]" />
          </div>
          <div className="min-w-0">
            <h3 id="temp-password-title" className="text-sm font-semibold text-[#fafafa]">{tr("Temporary password")}</h3>
            <p className="text-xs text-[#71717a] mt-1 break-words">{tr("For {email}. Pass it on to the player: they sign in with their email and this password, and the site asks them to choose their own.", { email })}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <code className="flex-1 select-all text-center font-mono text-lg tracking-wider text-[#fafafa] bg-[#09090b] border border-[#27272a] rounded-lg px-3 py-2">{password}</code>
          <button
            onClick={copy}
            className="p-2.5 rounded-lg bg-[#27272a] text-[#a1a1aa] hover:text-[#fafafa] hover:bg-[#3f3f46] transition"
            title={tr("Copy")}
            aria-label={tr("Copy")}
          >
            {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
          </button>
        </div>
        <p className="text-[11px] text-[#52525b]">{tr("The password is shown only once. If it is lost, reset it again.")}</p>
        <div className="flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-[#fafafa] hover:bg-[#e4e4e7] text-[#09090b] transition"
          >{tr("Done")}</button>
        </div>
      </div>
    </div>
  );
}
