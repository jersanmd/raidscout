import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, AlertTriangle, Info, ImagePlus, X } from "lucide-react";
import { checkinWithCode, uploadCheckinScreenshot, deleteCheckinScreenshot } from "@/entities";
import type { CheckinResult } from "@/entities";

import { tr, LOCALE } from "@/shared/i18n";

/**
 * The player's check-in: the code the raid leader announced, a screenshot when asked for, and the
 * answer. Used on the «Check in» page and in the window of a boss card.
 */
export function CheckinForm({ initialCode = "", target, onResult, autoFocus = true }: {
  initialCode?: string;
  /** the kill or activity run chosen on its card: a code of another check-in is refused */
  target?: string;
  onResult?: (result: CheckinResult) => void;
  autoFocus?: boolean;
}) {
  const [code, setCode] = useState(initialCode.toUpperCase());
  const [shot, setShot] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckinResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!shot) { setPreview(null); return; }
    const url = URL.createObjectURL(shot);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [shot]);

  // Ctrl+V anywhere on the page attaches an image from the clipboard
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find(i => i.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (file) { e.preventDefault(); setShot(file); }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const pickFile = (files: FileList | null) => {
    const file = files?.[0];
    if (file && file.type.startsWith("image/")) setShot(file);
    if (fileRef.current) fileRef.current.value = "";
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setBusy(true); setError(null); setResult(null);
    let path: string | null = null;
    try {
      if (shot) path = await uploadCheckinScreenshot(shot);
      const r = await checkinWithCode(code, path, target);
      setResult(r);
      onResult?.(r);
      if (r.status === "ok" || r.status === "already") { setCode(""); setShot(null); }
      // an upload that did not end up on attendance is removed (storage keeps attached ones)
      if (path && r.status !== "ok") deleteCheckinScreenshot(path).catch(() => {});
    } catch (err: any) {
      if (path) deleteCheckinScreenshot(path).catch(() => {});
      setError(err?.message || tr("Check-in failed"));
    } finally {
      setBusy(false);
    }
  };

  const when = result?.death_time ? new Date(result.death_time).toLocaleString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
  const needShot = result?.status === "screenshot_required" && !shot;

  return (
    <>
      <form onSubmit={submit} className="space-y-3">
        <input
          aria-label={tr("Check-in code")}
          value={code}
          // officers may set their own code of up to 12 letters or digits
          onChange={e => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12))}
          placeholder={tr("K7M2QX")}
          autoFocus={autoFocus}
          autoComplete="off"
          inputMode="text"
          className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-xl px-4 py-4 text-center font-mono text-3xl tracking-[0.3em] text-(--g-fafafa) placeholder:text-(--g-3f3f46) outline-none focus:border-(--g-52525b) focus:ring-1 focus:ring-(--g-27272a)"
        />

        <input ref={fileRef} type="file" accept="image/*" className="hidden" aria-label={tr("Screenshot")}
          onChange={e => pickFile(e.target.files)} />
        {preview ? (
          <div className="relative rounded-xl border border-(--g-27272a) bg-(--g-18181b) p-2">
            <img src={preview} alt={tr("Screenshot")} className="w-full max-h-56 object-contain rounded-lg" />
            <button type="button" onClick={() => setShot(null)} title={tr("Remove screenshot")}
              className="absolute top-3 right-3 p-1 rounded-md bg-black/60 text-(--g-d4d4d8) hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => fileRef.current?.click()}
            onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); pickFile(e.dataTransfer.files); }}
            className={`w-full flex flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-4 text-sm transition ${needShot ? "border-amber-600 bg-amber-950/20 text-amber-200" : "border-(--g-3f3f46) text-(--g-a1a1aa) hover:border-(--g-52525b) hover:text-(--g-d4d4d8)"}`}>
            <ImagePlus className="w-5 h-5" />
            <span>{tr("Attach a screenshot if the raid leader asks for one")}</span>
            <span className="text-xs text-(--g-71717a)">{tr("Click to choose a file or paste it with Ctrl+V")}</span>
          </button>
        )}

        <button
          type="submit"
          disabled={busy || code.length < 4}
          className="w-full py-3 rounded-xl font-semibold bg-(--g-f8fafc) text-(--g-040816) hover:bg-white disabled:opacity-40 transition text-sm"
        >
          {busy ? tr("Checking…") : tr("Check in")}
        </button>
      </form>

      <div className="mt-5" aria-live="polite">
        {result?.status === "ok" && (
          <Notice tone="ok" icon={<CheckCircle2 className="w-5 h-5" />}>
            <b>{result.member}</b>{" "}{tr("is on the attendance for")}{" "}<b>{result.boss}</b>{when && <> ({when})</>}.
            {result.dkp != null
              ? <div className="mt-1">{tr("Credited {dkp} DKP (multiplier ×{multiplier}).", { dkp: result.dkp, multiplier: result.multiplier ?? 1 })}</div>
              : result.multiplier != null && result.multiplier !== 1 && <div className="mt-1">{tr("Your multiplier: ×{multiplier}.", { multiplier: result.multiplier })}</div>}
          </Notice>
        )}
        {result?.status === "already" && (
          <Notice tone="info" icon={<Info className="w-5 h-5" />}>
            <b>{result.member}</b>{" "}{tr("is already on the attendance for")}{" "}<b>{result.boss}</b>{when && <> ({when})</>}.
          </Notice>
        )}
        {result?.status === "screenshot_required" && (
          <Notice tone="warn" icon={<AlertTriangle className="w-5 h-5" />}>{tr("This check-in needs a screenshot. Attach it and press Check in again.")}</Notice>
        )}
        {result?.status === "bad_screenshot" && (
          <Notice tone="warn" icon={<AlertTriangle className="w-5 h-5" />}>{tr("The screenshot did not upload. Attach it again.")}</Notice>
        )}
        {result?.status === "invalid_code" && (
          <Notice tone="warn" icon={<AlertTriangle className="w-5 h-5" />}>{tr("This code is wrong or check-in has already closed.")}</Notice>
        )}
        {result?.status === "other_target" && (
          <Notice tone="warn" icon={<AlertTriangle className="w-5 h-5" />}>{tr("This code is for another check-in: {name}. Press «Check in» on its card.", { name: result.boss ?? "" })}</Notice>
        )}
        {result?.status === "not_linked" && (
          <Notice tone="warn" icon={<AlertTriangle className="w-5 h-5" />}>{tr("Your account is not linked to a character on this server yet.")}{" "}<Link to="/join" className="underline text-(--g-fafafa)">{tr("Claim your character")}</Link>{tr(", wait for an officer to approve it, then check in again.")}</Notice>
        )}
        {result?.status === "too_many_tries" && (
          <Notice tone="warn" icon={<AlertTriangle className="w-5 h-5" />}>{tr("Too many wrong codes. Wait a few minutes and try again.")}</Notice>
        )}
        {error && <Notice tone="warn" icon={<AlertTriangle className="w-5 h-5" />}>{error}</Notice>}
      </div>
    </>
  );
}

function Notice({ tone, icon, children }: { tone: "ok" | "info" | "warn"; icon: React.ReactNode; children: React.ReactNode }) {
  const cls = {
    ok: "border-emerald-800/50 bg-emerald-950/30 text-emerald-300",
    info: "border-(--g-27272a) bg-(--g-18181b) text-(--g-d4d4d8)",
    warn: "border-amber-800/50 bg-amber-950/30 text-amber-200",
  }[tone];
  return <div role="status" className={`flex gap-3 items-start rounded-xl border px-4 py-3 text-sm ${cls}`}>{icon}<div>{children}</div></div>;
}
