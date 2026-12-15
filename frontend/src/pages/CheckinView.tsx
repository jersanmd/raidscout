import { useSearchParams } from "react-router-dom";
import { KeyRound } from "lucide-react";
import { CheckinForm } from "@/features/checkin/ui/CheckinForm";

import { tr } from "@/shared/i18n";
/**
 * Player page: enter the code the raid leader announced, with a screenshot when the raid
 * leader asks for one, to be added to the kill's attendance. The same form opens from the
 * «Check in» button on a boss card while its check-in is open.
 */
export function CheckinView() {
  const [params] = useSearchParams();
  return (
    <div className="max-w-md mx-auto py-10 px-4">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-xl bg-emerald-950/40 border border-emerald-800/50 flex items-center justify-center">
          <KeyRound className="w-5 h-5 text-emerald-400" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-(--g-fafafa)">{tr("Check in")}</h1>
          <p className="text-sm text-(--g-a1a1aa)">{tr("Enter the code the raid leader announced")}</p>
        </div>
      </div>
      <CheckinForm initialCode={params.get("code") || ""} />
    </div>
  );
}
