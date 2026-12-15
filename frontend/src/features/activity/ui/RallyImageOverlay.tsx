import { Check, Sparkles, AlertCircle, UserCheck } from "lucide-react";
import { ZoomableImage } from "@/shared/ui/ZoomableImage";

import { tr, trj } from "@/shared/i18n";
interface RallyImageOverlayProps {
  src: string;
  alt: string;
  /** Names of participants already checked in the attendance list */
  attendingNames?: string[];
  exactMatches?: string[];
  fuzzyMatches?: Map<string, { id: string; name: string }>;
  unmatched?: string[];
  alreadyAttended?: string[];
  className?: string;
  onClick?: (e: React.MouseEvent) => void;
}

/**
 * Renders a rally image with a bar of name badges below it.
 * In ParticipantModal: shows who's already checked as attending.
 * In DeathRecordModal: shows AI-detected names with match status.
 */
export function RallyImageOverlay({
  src,
  alt,
  attendingNames = [],
  exactMatches = [],
  fuzzyMatches = new Map(),
  unmatched = [],
  alreadyAttended = [],
  className = "",
  onClick,
}: RallyImageOverlayProps) {
  const hasAnyResults =
    attendingNames.length > 0 ||
    exactMatches.length > 0 ||
    fuzzyMatches.size > 0 ||
    unmatched.length > 0 ||
    alreadyAttended.length > 0;

  if (!hasAnyResults) {
    return <div onClick={onClick}><ZoomableImage src={src} alt={alt} className={className} /></div>;
  }

  return (
    <div className="flex flex-col items-center" onClick={onClick}>
      <ZoomableImage src={src} alt={alt} className={className} />

      {/* Name badge bar — below the image, never blocking content */}
      <div className="w-full p-3 bg-black/80 rounded-b-lg">
        <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
          {/* Attending (checked) — green ✓ */}
          {attendingNames.map((name) => (
            <span
              key={`attending-${name}`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-emerald-900/80 text-emerald-200 border border-emerald-700/50"
            >
              <Check className="w-2.5 h-2.5 shrink-0" />
              {name}
            </span>
          ))}

          {/* AI: exact matches — green ✓ */}
          {exactMatches.map((name) => (
            <span
              key={`exact-${name}`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-emerald-900/80 text-emerald-200 border border-emerald-700/50"
              title={tr("Matched & checked: {name}", { name })}
            >
              <Check className="w-2.5 h-2.5 shrink-0" />
              {name}
            </span>
          ))}

          {/* AI: fuzzy matches — amber ✓ */}
          {[...fuzzyMatches.entries()].map(([detected, member]) => (
            <span
              key={`fuzzy-${detected}`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-amber-900/80 text-amber-200 border border-amber-700/50"
            >
              <Check className="w-2.5 h-2.5 shrink-0" />
              {member.name}
            </span>
          ))}

          {/* AI: unmatched — red ? */}
          {unmatched.map((name) => (
            <span
              key={`unm-${name}`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-red-900/80 text-red-200 border border-red-700/50"
              title={tr("Not matched — needs manual add: {name}", { name })}
            >
              <AlertCircle className="w-2.5 h-2.5 shrink-0" />
              {name}
            </span>
          ))}

          {/* AI: already attending — gray */}
          {alreadyAttended.map((name) => (
            <span
              key={`att-${name}`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-(--g-3f3f46) text-(--g-a1a1aa) border border-(--g-52525b)"
              title={tr("Already attending: {name}", { name })}
            >
              <Sparkles className="w-2.5 h-2.5 shrink-0" />
              {name}
            </span>
          ))}
        </div>

        {/* Summary count row */}
        <div className="flex items-center gap-2 mt-1.5">
          {attendingNames.length > 0 && (
            <span className="text-[11px] text-emerald-400">{trj("{length} ✓ checked", { length: attendingNames.length })}</span>
          )}
          {exactMatches.length > 0 && (
            <span className="text-[11px] text-emerald-400">{trj("{length} AI ✓", { length: exactMatches.length })}</span>
          )}
          {fuzzyMatches.size > 0 && (
            <span className="text-[11px] text-amber-400">{trj("{size} AI ~", { size: fuzzyMatches.size })}</span>
          )}
          {unmatched.length > 0 && (
            <span className="text-[11px] text-red-400">{trj("{length} AI ?", { length: unmatched.length })}</span>
          )}
        </div>
      </div>
    </div>
  );
}
