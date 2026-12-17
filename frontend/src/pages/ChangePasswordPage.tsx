import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "@/entities";
import { useAuth } from "@/entities/session/AuthContext";
import { Lock, Loader2, CheckCircle, ArrowLeft, ArrowRight, Eye, EyeOff } from "lucide-react";

import { tr } from "@/shared/i18n";
import { SITE_NAME } from "@/shared/config/selfHosted";
export function ChangePasswordPage() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  // Signed in with a temporary password the clan owner issued (reset_member_password); the site
  // keeps sending them here until they choose their own, which clears the mark.
  const isTemp = user?.user_metadata?.temp_password === true;

  // Only accessible when coming from a password reset link (user has a recovery session)
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      // No session — redirect to forgot password
      navigate("/forgot-password", { replace: true });
    }
  }, [user, authLoading, navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < 6) {
      setError(tr("Password must be at least 6 characters."));
      return;
    }
    if (password !== confirm) {
      setError(tr("Passwords do not match."));
      return;
    }

    setSaving(true);
    const { error: err } = await supabase.auth.updateUser(isTemp ? { password, data: { temp_password: null } } : { password });
    setSaving(false);

    if (err) {
      setError((err as { code?: string }).code === "same_password" ? tr("The new password must be different from the current one.") : err.message);
    } else {
      setSuccess(true);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-(--g-09090b) flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-(--g-71717a) animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-(--g-09090b) flex items-center justify-center px-4">
      <div className="w-full max-w-md">
        {!isTemp && !success && (
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm text-(--g-a1a1aa) hover:text-(--g-fafafa) mb-8 transition"
          >
            <ArrowLeft className="w-4 h-4" />{tr("Back to {site}", { site: SITE_NAME })}</Link>
        )}
        <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-2xl p-6 sm:p-8">
          {success ? (
            <div className="text-center space-y-5">
              <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-emerald-500/10">
                <CheckCircle className="w-7 h-7 text-emerald-400" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-(--g-fafafa)">{tr("Password changed!")}</h1>
                <p className="text-sm text-(--g-a1a1aa) mt-1.5">{tr("Your password has been updated successfully.")}</p>
              </div>
              <button
                onClick={() => navigate("/", { replace: true })}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition"
              >{tr("Go to {site}", { site: SITE_NAME })}<ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <>
              <div className="text-center mb-6">
                <div className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-(--g-27272a) mb-3">
                  <Lock className="w-5 h-5 text-(--g-a1a1aa)" />
                </div>
                <h1 className="text-xl font-bold text-(--g-fafafa)">{tr("Set new password")}</h1>
                <p className="text-sm text-(--g-a1a1aa) mt-1.5">{tr("Enter a new password for")}{" "}{user?.email ? <strong className="text-(--g-d4d4d8)">{user.email}</strong> : tr("your account")}.
                </p>
              </div>

              {isTemp && (
                <p className="text-xs text-amber-300/90 bg-amber-400/10 border border-amber-400/20 rounded-lg px-3 py-2 mb-4">{tr("You signed in with a temporary password from the clan leader. Choose your own password to continue.")}</p>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-(--g-a1a1aa) mb-1.5 ml-1">{tr("New Password")}</label>
                  <div className="relative">
                    <input
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      minLength={6}
                      placeholder={tr("At least 6 characters")}
                      className="w-full px-4 py-3 bg-(--g-09090b) border border-(--g-27272a) rounded-xl text-sm text-(--g-fafafa) placeholder-(--g-71717a) outline-none focus:border-(--g-52525b) transition pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-(--g-52525b) hover:text-(--g-a1a1aa) transition"
                      tabIndex={-1}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-(--g-a1a1aa) mb-1.5 ml-1">{tr("Confirm New Password")}</label>
                  <input
                    type={showPassword ? "text" : "password"}
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    required
                    minLength={6}
                    placeholder={tr("Re-enter new password")}
                    className={`w-full px-4 py-3 bg-(--g-09090b) border rounded-xl text-sm text-(--g-fafafa) placeholder-(--g-71717a) outline-none transition ${
                      confirm && password !== confirm
                        ? "border-red-500/50 focus:border-red-500/50"
                        : confirm && password === confirm
                          ? "border-emerald-500/50 focus:border-emerald-500/50"
                          : "border-(--g-27272a) focus:border-(--g-52525b)"
                    }`}
                  />
                </div>

                {error && (
                  <p className="text-xs text-red-400 bg-red-400/10 border border-red-400/20 rounded-lg px-3 py-2">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={saving || password.length < 6 || password !== confirm}
                  className="w-full flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition disabled:opacity-40"
                >
                  {saving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Lock className="w-4 h-4" />
                  )}
                  {saving ? tr("Updating...") : tr("Set New Password")}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
