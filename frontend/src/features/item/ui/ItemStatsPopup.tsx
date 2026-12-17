import { useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { Info, X } from "lucide-react";
import { getItemStats } from "@/entities/item/stats";

import { tr } from "@/shared/i18n";

interface Props {
  itemId: string;
  className?: string;
  children?: React.ReactNode;
}

const num = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString("en-US"));
const isTorso = (s: { slot?: string | null; gear_type?: string | null }) =>
  s.slot === "chest" || s.slot === "fullbody" || /body/i.test(s.gear_type ?? "");

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-0.5">
      <span className="text-[11px] text-(--g-71717a)">{label}</span>
      <span className="text-[12px] text-(--g-e4e4e7) font-mono tabular-nums">{value}</span>
    </div>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="mt-3">
      <p className="text-[10px] text-(--g-52525b) uppercase tracking-wider mb-1">{title}</p>
      <ul className="space-y-0.5">
        {items.map((b, i) => (
          <li key={i} className="text-[11px] text-(--g-a1a1aa) leading-snug">
            {b}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ItemStatsPopup({ itemId, className = "", children }: Props) {
  const [open, setOpen] = useState(false);

  const { data, isFetching } = useQuery({
    queryKey: ["item_stats", itemId],
    queryFn: () => getItemStats(itemId),
    enabled: open,
    staleTime: 5 * 60_000,
  });

  const s = data;
  const variants = s?.set_variants ?? [];
  const rareTop = s?.rare_bonuses ?? [];
  // либо плоский список, либо по сетам — иначе одни и те же бонусы рисуются дважды
  const perSet = variants.filter((v) => (v.rareBonuses?.length ?? 0) > 0);
  const flatRare = rareTop.length ? rareTop : variants.flatMap((v) => v.rareBonuses ?? []);
  const showFlatRare = perSet.length === 0;

  const shownNumbers = [s?.pdef, s?.mdef, s?.patk, s?.matk].filter((v) => v != null).map(String);
  const keyStat = s?.key_stat?.trim() ?? "";
  const keyStatNumbers = keyStat.match(/\d+/g) ?? [];
  const keyStatIsDuplicate = keyStatNumbers.length > 0 && keyStatNumbers.every((n) => shownNumbers.includes(n));
  const keyStatText = keyStat
    .replace(/\bm\.?\s*def\b/gi, tr("M.Def"))
    .replace(/\bp\.?\s*def\b/gi, tr("P.Def"))
    .replace(/\bm\.?\s*atk\b/gi, tr("M.Atk"))
    .replace(/\bp\.?\s*atk\b/gi, tr("P.Atk"));

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        className={`inline-flex items-center gap-1.5 text-left ${className}`}
        title={tr("Show item properties")}
      >
        {children ?? <Info className="w-4 h-4 text-(--g-52525b)" />}
      </button>
      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4"
            onClick={() => setOpen(false)}
          >
            <div
              className="bg-(--g-09090b) border border-(--g-27272a) rounded-2xl w-full max-w-md max-h-[85vh] overflow-y-auto p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-(--g-fafafa)">
                    {s?.grade && <GradeBadge grade={s.grade} />}
                    {s?.is_rare && <span className="text-amber-500 mr-1">[RARE]</span>}
                    {s?.name ?? "…"}
                  </p>
                  {s?.category && <p className="text-[11px] text-(--g-71717a) mt-0.5">{s.category}</p>}
                </div>
                <button
                  onClick={() => setOpen(false)}
                  aria-label={tr("Close")}
                  title={tr("Close")}
                  className="text-(--g-52525b) hover:text-(--g-fafafa) shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {!s ? (
                <p className="text-[11px] text-(--g-52525b) mt-4">{isFetching ? "…" : tr("No stats for this item")}</p>
              ) : (
                <>
                  <div className="mt-4 bg-(--g-0d0d11) border border-(--g-1e1e2a) rounded-xl px-3 py-2">
                    <Row label={tr("P.Def")} value={num(s.pdef)} />
                    <Row label={tr("M.Def")} value={num(s.mdef)} />
                    {s.patk != null && <Row label={tr("P.Atk")} value={num(s.patk)} />}
                    {s.matk != null && <Row label={tr("M.Atk")} value={num(s.matk)} />}
                    {s.weight != null && <Row label={tr("Weight")} value={num(s.weight)} />}
                  </div>

                  {keyStat && !keyStatIsDuplicate && <p className="text-[12px] text-amber-400 mt-3">{keyStatText}</p>}

                  {/* сет и его бонусы — только у тела: на остальных частях они повторяются */}
                  {isTorso(s) && s.set_name && (
                    <div className="mt-4">
                      <p className="text-[11px] text-(--g-d4d4d8) font-medium">{s.set_name}</p>
                      <List title={tr("Set bonuses")} items={s.set_bonuses ?? []} />
                    </div>
                  )}

                  {showFlatRare && <List title={tr("Rare bonuses")} items={flatRare} />}

                  {perSet.length > 0 && (
                    <div className="mt-4">
                      <p className="text-[10px] text-(--g-52525b) uppercase tracking-wider mb-1">{tr("Depends on the set")}</p>
                      <div className="space-y-2">
                        {perSet.map((v, i) => (
                          <div key={i} className="text-[11px]">
                            <span className="text-(--g-a1a1aa)">{v.setName}</span>
                            <ul className="text-(--g-71717a) mt-0.5 space-y-0.5">
                              {(v.rareBonuses ?? []).map((b, j) => (
                                <li key={j}>{b}</li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export const GRADE_COLOR: Record<string, string> = {
  NG: "#9aa0a6",
  D: "#7fb069",
  C: "#5aa9e6",
  B: "#b07ce8",
  A: "#e8b04a",
  S: "#e85a5a",
  "S-80": "#f0d264",
};

// Картинку грейда берём из public/grade/<G>.webp, если её положили; иначе — буквеный значок.
export function GradeBadge({ grade, size = 16 }: { grade: string; size?: number }) {
  const key = grade.toUpperCase();
  const [missing, setMissing] = useState(false);
  const src = `/grade/${key}.webp`;

  if (!missing) {
    return (
      <img
        src={src}
        alt={grade}
        title={grade}
        width={size}
        height={size}
        onError={() => setMissing(true)}
        className="inline-block align-middle mr-1"
        style={{ width: size, height: size, objectFit: "contain" }}
      />
    );
  }

  return (
    <span
      className="inline-flex items-center justify-center align-middle mr-1 rounded font-bold"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.62,
        color: GRADE_COLOR[key] ?? "#a1a1aa",
        border: `1px solid ${GRADE_COLOR[key] ?? "#52525b"}66`,
        backgroundColor: `${GRADE_COLOR[key] ?? "#52525b"}1a`,
      }}
    >
      {key === "S-80" ? "80" : key}
    </span>
  );
}
