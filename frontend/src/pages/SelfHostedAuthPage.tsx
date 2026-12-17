import { useState } from "react";
import { Link } from "react-router-dom";
import { Mail, Eye, EyeOff, LogIn, UserPlus, AlertTriangle, CheckCircle } from "lucide-react";
import { useAuth } from "@/entities/session/AuthContext";
import { LanguageSwitcher } from "@/features/language/ui/LanguageSwitcher";
import { ThemeSwitcher } from "@/features/theme/ui/ThemeSwitcher";
import { SITE_NAME, SOURCE_URL } from "@/shared/config/selfHosted";
import { tr } from "@/shared/i18n";

/** Self-hosted mode: the clan's own instance opens on sign-in, without the marketing site. */
export function SelfHostedAuthPage() {
  const { signIn, signUp } = useAuth();
  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const switchMode = (signUpMode: boolean) => {
    setIsSignUp(signUpMode);
    setError(null);
    setSuccess(null);
    setConfirmPassword("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (isSignUp) {
      if (password !== confirmPassword) { setError(tr("Passwords do not match.")); return; }
      if (password.length < 8) { setError(tr("Password must be at least 8 characters.")); return; }
    }
    setLoading(true);
    const { error: err } = isSignUp ? await signUp(email, password) : await signIn(email, password);
    if (err) setError(err);
    else if (isSignUp) setSuccess(tr("Account created! You're signed in."));
    setLoading(false);
  };

  const input = "w-full px-4 py-3 bg-(--g-18181b) border border-(--g-27272a) rounded-xl text-(--g-fafafa) placeholder-(--g-71717a) text-sm outline-none focus:border-(--g-52525b) transition";
  const tab = (active: boolean) =>
    `flex-1 py-2 rounded-lg text-xs font-medium transition ${active ? "bg-(--g-ink)/[0.06] text-(--g-fafafa)" : "text-(--g-fafafa)/40 hover:text-(--g-fafafa)/70"}`;

  return (
    <div className="min-h-screen bg-(--g-09090b) text-(--g-fafafa) flex flex-col">
      <header className="h-12 px-4 flex items-center gap-2 border-b border-(--g-1a1a1e)">
        <img src="/emblem.png" alt="" className="h-6 w-auto" />
        <span className="font-semibold text-sm">{SITE_NAME}</span>
        <div className="flex-1" />
        <LanguageSwitcher />
        <ThemeSwitcher />
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-sm">
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold">{tr("Clan DKP")}</h1>
            <p className="text-sm text-(--g-a1a1aa) mt-1.5">{tr("Boss timers, raid attendance and DKP points")}</p>
          </div>

          <form onSubmit={handleSubmit} className="rounded-2xl border border-(--g-27272a) p-6 space-y-4">
            <div className="flex bg-(--g-18181b) rounded-xl p-1">
              <button type="button" onClick={() => switchMode(false)} className={tab(!isSignUp)}>{tr("Sign In")}</button>
              <button type="button" onClick={() => switchMode(true)} className={tab(isSignUp)}>{tr("Sign Up")}</button>
            </div>

            <label className="block">
              <span className="block text-xs font-medium text-(--g-a1a1aa) mb-1.5 ml-1">{tr("Email")}</span>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-(--g-52525b)" />
                <input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email"
                  placeholder={tr("you@example.com")} className={`${input} pl-10`} />
              </div>
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-(--g-a1a1aa) mb-1.5 ml-1">{tr("Password")}</span>
              <div className="relative">
                <input type={showPassword ? "text" : "password"} value={password} onChange={e => setPassword(e.target.value)} required minLength={6}
                  autoComplete={isSignUp ? "new-password" : "current-password"} placeholder="••••••••" className={`${input} pr-10`} />
                <button type="button" tabIndex={-1} onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? tr("Hide password") : tr("Show password")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-(--g-71717a) hover:text-(--g-d4d4d8)">
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>

            {isSignUp && (
              <label className="block">
                <span className="block text-xs font-medium text-(--g-a1a1aa) mb-1.5 ml-1">{tr("Confirm Password")}</span>
                <input type={showPassword ? "text" : "password"} value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} required minLength={6}
                  autoComplete="new-password" placeholder="••••••••" className={input} />
              </label>
            )}

            {!isSignUp && (
              <div className="flex justify-end">
                <Link to="/forgot-password" className="text-xs text-(--g-71717a) hover:text-(--g-fafafa) transition">{tr("Forgot password?")}</Link>
              </div>
            )}

            {success && <div className="flex items-start gap-2 text-emerald-400 text-sm bg-emerald-400/10 border border-emerald-400/20 rounded-xl px-3 py-2"><CheckCircle className="w-4 h-4 shrink-0 mt-0.5" /><span>{success}</span></div>}
            {error && <div className="flex items-start gap-2 text-red-400 text-sm bg-red-400/10 border border-red-400/20 rounded-xl px-3 py-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /><span>{error}</span></div>}

            <button type="submit" disabled={loading}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl font-semibold bg-(--g-fafafa) text-(--g-09090b) hover:bg-white disabled:opacity-40 transition text-sm">
              {loading
                ? <span className="w-4 h-4 border-2 border-(--g-09090b)/30 border-t-(--g-09090b) rounded-full animate-spin" />
                : <>{isSignUp ? <UserPlus className="w-4 h-4" /> : <LogIn className="w-4 h-4" />}{isSignUp ? tr("Create Account") : tr("Sign In")}</>}
            </button>
          </form>
        </div>
      </main>

      {SOURCE_URL && (
        <footer className="px-4 py-3 text-center text-[11px] text-(--g-52525b)">
          {tr("Free software under the AGPL.")}{" "}
          <a href={SOURCE_URL} target="_blank" rel="noreferrer" className="underline hover:text-(--g-a1a1aa)">{tr("Source code")}</a>
        </footer>
      )}
    </div>
  );
}
