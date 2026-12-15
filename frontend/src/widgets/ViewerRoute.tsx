import { useEffect, useState } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/entities/session/AuthContext";

import { tr } from "@/shared/i18n";
/**
 * ViewerRoute — auto-authenticates a viewer via URL key.
 * Route: /view/:viewerKey
 * After successful auth, renders the app. On failure, shows an error.
 */
export function ViewerRoute() {
  const { viewerKey } = useParams<{ viewerKey: string }>();
  const { viewerSignIn, isViewer } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!viewerKey) {
      setError(tr("No viewer key provided."));
      setLoading(false);
      return;
    }

    // Allow re-auth if navigating with a different viewer key
    let cancelled = false;
    (async () => {
      const { error: err } = await viewerSignIn(viewerKey);
      if (cancelled) return;
      if (err) {
        setError(err);
      }
      setLoading(false);
    })();

    return () => { cancelled = true; };
  }, [viewerKey, viewerSignIn, isViewer]);

  // Redirect to the target page (or home) after successful viewer sign-in
  useEffect(() => {
    if (isViewer) {
      const redirect = new URLSearchParams(window.location.search).get("redirect");
      navigate(redirect || "/", { replace: true });
    }
  }, [isViewer, navigate]);

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950">
        <div className="text-center space-y-4 max-w-sm px-4">
          <div className="w-12 h-12 mx-auto rounded-xl bg-red-900/30 flex items-center justify-center">
            <span className="text-2xl">🔑</span>
          </div>
          <h1 className="text-xl font-bold text-(--g-fafafa)">{tr("Invalid Viewer Key")}</h1>
          <p className="text-slate-400 text-sm">{error}</p>
          <button
            onClick={() => navigate("/", { replace: true })}
            className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 transition text-sm"
          >{tr("Go to Login")}</button>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950">
        <div className="w-8 h-8 border-2 border-slate-600 border-t-emerald-500 rounded-full animate-spin" />
      </div>
    );
  }

  return null;
}
