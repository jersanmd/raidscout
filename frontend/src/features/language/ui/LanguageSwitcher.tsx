import { LANG, setLang, tr, type Lang } from "@/shared/i18n";

const LANGS: { code: Lang; label: string }[] = [
  { code: "ru", label: "RU" },
  { code: "en", label: "EN" },
];

/** RU | EN toggle. Switching reloads the page in the chosen language. */
export function LanguageSwitcher({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center rounded-md border border-(--g-27272a) overflow-hidden shrink-0 ${className}`} role="group" aria-label={tr("Language")}>
      {LANGS.map(({ code, label }) => (
        <button
          key={code}
          type="button"
          onClick={() => setLang(code)}
          aria-pressed={LANG === code}
          className={`px-1.5 py-0.5 text-[11px] font-semibold transition ${LANG === code ? "bg-(--g-27272a) text-(--g-fafafa)" : "text-(--g-71717a) hover:text-(--g-d4d4d8)"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
