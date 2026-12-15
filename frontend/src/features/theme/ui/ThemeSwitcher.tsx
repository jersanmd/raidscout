import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/shared/ui/ThemeContext";
import { tr } from "@/shared/i18n";

/** Light / dark theme toggle, sits next to the RU | EN switch. The choice is kept in this browser. */
export function ThemeSwitcher({ className = "" }: { className?: string }) {
  const { theme, toggleTheme } = useTheme();
  const light = theme === "light";
  const label = light ? tr("Dark theme") : tr("Light theme");
  return (
    <button
      type="button"
      onClick={toggleTheme}
      title={label}
      aria-label={label}
      className={`flex items-center justify-center w-[26px] h-[22px] rounded-md border border-(--g-27272a) text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition shrink-0 ${className}`}
    >
      {light ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
    </button>
  );
}
