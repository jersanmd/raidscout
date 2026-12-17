import { useState, useEffect } from "react";
import { Wrench, LogIn } from "lucide-react";
import { supabase } from "@/entities";
import { useAuth } from "@/entities/session/AuthContext";

import { tr } from "@/shared/i18n";
import { SITE_NAME } from "@/shared/config/selfHosted";
export function MaintenancePage() {
  const { user } = useAuth();
  const [endTime, setEndTime] = useState<string | null>(null);
  const [showLogin, setShowLogin] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    supabase.from("app_settings").select("value")
      .eq("key", "maintenance_end").maybeSingle()
      .then(({ data }) => {
        if (data) setEndTime(new Date((data as any).value).toLocaleString(undefined, {
          month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
        }));
      }, () => {});
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const { data, error: signInError } = await supabase.auth.signInWithPassword({ email, password });
      if (signInError) {
        setError(signInError.message);
        setLoading(false);
        return;
      }
      // Check if user is admin — only admins can bypass maintenance
      const { data: roleData } = await supabase.from("user_roles").select("role").eq("user_id", data.user.id).maybeSingle();
      if ((roleData as any)?.role !== "admin") {
        setError(tr("Only administrators can access the site during maintenance."));
        await supabase.auth.signOut();
        setLoading(false);
        return;
      }
      window.location.href = "/";
    } catch { setError(tr("Login failed.")); setLoading(false); }
  };

  return (
    <div className="min-h-screen bg-(--g-09090b) flex items-center justify-center p-4">
      <div className="text-center max-w-md space-y-6">
        <div className="flex items-center justify-center w-16 h-16 mx-auto rounded-2xl bg-(--g-18181b) border border-(--g-27272a)">
          <Wrench className="w-8 h-8 text-amber-400" />
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-bold text-(--g-fafafa)">{tr("Under Maintenance")}</h1>
          <p className="text-(--g-a1a1aa) leading-relaxed">{tr("{site} is currently undergoing scheduled maintenance and will be temporarily unavailable.", { site: SITE_NAME })}</p>
          {endTime ? (
            <p className="text-sm text-(--g-71717a)">{tr("Expected to be back by")}{" "}<span className="text-(--g-fafafa) font-medium">{endTime}</span>
            </p>
          ) : (
            <p className="text-sm text-(--g-71717a)">{tr("We will be back shortly. Your data, guilds, and leaderboards are safe.")}</p>
          )}
        </div>
        <div className="flex items-center justify-center gap-2">
          <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
          <span className="text-xs text-(--g-52525b)">{tr("Maintenance in progress")}</span>
        </div>

        {!user && (
          !showLogin ? (
            <button onClick={() => setShowLogin(true)} className="text-xs text-(--g-52525b) hover:text-(--g-a1a1aa) transition flex items-center gap-1 mx-auto">
              <LogIn className="w-3 h-3" />{tr("Admin access")}</button>
          ) : (
            <form onSubmit={handleLogin} className="space-y-3 pt-2 max-w-xs mx-auto">
              <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder={tr("Email")} required
                className="w-full px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder-(--g-52525b) outline-none focus:border-(--g-52525b) transition" />
              <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder={tr("Password")} required
                className="w-full px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder-(--g-52525b) outline-none focus:border-(--g-52525b) transition" />
              {error && <p className="text-xs text-red-400">{error}</p>}
              <button type="submit" disabled={loading || !email || !password}
                className="w-full py-2 rounded-lg text-sm font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-d4d4d8) transition disabled:opacity-50">
                {loading ? tr("Signing in...") : tr("Sign In")}
              </button>
            </form>
          )
        )}

        <p className="text-xs text-(--g-52525b) pt-4">{SITE_NAME}</p>
      </div>
    </div>
  );
}