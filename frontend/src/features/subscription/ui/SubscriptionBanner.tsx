import { SELF_HOSTED } from "@/shared/config/selfHosted";
import { Link } from "react-router-dom";
import { useAuth } from "@/entities/session/AuthContext";
import { useServer } from "@/entities/server/ServerContext";
import { AlertTriangle, Clock, ArrowRight } from "lucide-react";

import { tr, LOCALE } from "@/shared/i18n";
/**
 * Banner showing subscription status for server owners (all states) and moderators (expired only).
 * Links to /billing for plan management and subscription.
 */
export function SubscriptionBanner() {
  if (SELF_HOSTED) return null;
  const { user, isViewer, userRole } = useAuth();
  const { currentServer } = useServer();

  if (!currentServer) return null;
  if (!user && !isViewer) return null;

  // Admins viewing a server should never see subscription banners
  if (userRole === "admin") return null;

  const isOwner = currentServer.role === "owner";
  const isMod = currentServer.role === "moderator";

  // Mods only see expired banner; viewers see trial and expired; owners see all
  if (isMod && !currentServer.isExpired) return null;
  if (!isOwner && !isMod && !isViewer) return null;

  const now = new Date();
  const trialEnd = currentServer.trial_ends_at ? new Date(currentServer.trial_ends_at) : null;
  const subEnd = currentServer.subscription_ends_at ? new Date(currentServer.subscription_ends_at) : null;

  const trialDaysLeft = trialEnd && trialEnd > now
    ? Math.ceil((trialEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
    : 0;

  const subDaysLeft = subEnd && subEnd > now
    ? Math.ceil((subEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
    : 0;

  const isSubActive = subDaysLeft > 0;

  // Never show banner for Pro users — the nav badge is enough
  if (isSubActive) return null;

  const isTrialActive = trialDaysLeft > 0;
  const state = isTrialActive ? "trial" : "expired";

  const config = {
    trial: {
      bg: "bg-(--g-18181b)/60 border-(--g-27272a)",
      iconBg: "bg-(--g-27272a)",
      icon: <Clock className="w-4 h-4 text-(--g-a1a1aa)" />,
      title: tr("Free trial — {trialDaysLeft} day{v1} remaining", { trialDaysLeft, v1: trialDaysLeft !== 1 ? "s" : "" }),
      subtitle: trialEnd ? tr("Ends {toLocaleDateString}. We hope you're enjoying RaidScout!", { toLocaleDateString: trialEnd.toLocaleDateString(LOCALE, { month: "long", day: "numeric", year: "numeric" }) }) : "",
      titleColor: "text-(--g-d4d4d8)",
      subColor: "text-(--g-71717a)",
      linkColor: "text-(--g-a1a1aa) hover:text-white border-(--g-3f3f46) hover:border-(--g-52525b)",
    },
    expired: {
      bg: "bg-red-950/60 border-red-800/60",
      iconBg: "bg-red-900/50",
      icon: <AlertTriangle className="w-4 h-4 text-red-400" />,
      title: isOwner
        ? (subEnd && subEnd < now ? tr("Access expired") : tr("Free trial expired"))
        : tr("Access expired"),
      subtitle: isOwner
        ? tr("Restore full access via the billing dashboard.")
        : tr("Contact the server owner to restore full access."),
      titleColor: "text-red-200",
      subColor: "text-red-400/80",
      linkColor: "text-red-300 hover:text-red-100 border-red-500/30 hover:border-red-500/50",
    },
  }[state];

  return (
    <div className={`border-b ${config.bg}`}>
      <div className="max-w-[90rem] mx-auto px-4 py-2.5 flex items-center gap-3">
        <div className={`shrink-0 flex items-center justify-center w-8 h-8 rounded-lg ${config.iconBg}`}>
          {config.icon}
        </div>

        <div className="flex-1 min-w-0">
          <p className={`text-sm font-medium ${config.titleColor}`}>{config.title}</p>
          <p className={`text-xs ${config.subColor}`}>{config.subtitle}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isOwner && (
            <Link
              to="/billing"
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition ${config.linkColor}`}
            >{tr("Manage Billing")}<ArrowRight className="w-3 h-3" />
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
