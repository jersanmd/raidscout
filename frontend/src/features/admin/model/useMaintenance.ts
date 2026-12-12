import { useState, useEffect } from "react";
import { supabase } from "@/entities";

export function useMaintenance() {
  const [isMaintenance, setIsMaintenance] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // The whole site waits for this check, so it is not retried and gives up after 5 s:
    // when the API cannot be reached, the sign-in page opens and shows the error there.
    supabase.from("app_settings").select("value")
      .eq("key", "maintenance_mode")
      .retry(false)
      .abortSignal(AbortSignal.timeout(5000))
      .then(
        ({ data, error }) => {
          if (!error && data?.length > 0) {
            setIsMaintenance((data[0] as any)?.value === "true");
          }
          setLoading(false);
        },
        () => setLoading(false)
      );
  }, []);

  return { isMaintenance, loading };
}