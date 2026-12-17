import { useState } from "react";
import { useAuth } from "@/entities/session/AuthContext";
import { Loader2, Key } from "lucide-react";

import { tr } from "@/shared/i18n";
export function ChangePasswordSection() {
  const { changePassword } = useAuth();
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const handleChangePassword = async () => {
    setMessage(null);
    if (!oldPassword) return setMessage({ type: "error", text: tr("Please enter your current password.") });
    if (newPassword.length < 6) return setMessage({ type: "error", text: tr("New password must be at least 6 characters.") });
    if (newPassword !== confirmPassword) return setMessage({ type: "error", text: tr("New passwords do not match.") });
    if (oldPassword === newPassword) return setMessage({ type: "error", text: tr("New password must be different from your current password.") });

    setSaving(true);
    const { error } = await changePassword(newPassword);
    setSaving(false);

    if (error) {
      setMessage({ type: "error", text: error });
    } else {
      setMessage({ type: "success", text: tr("Password changed successfully!") });
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
    }
  };

  return (
    <div className="space-y-4">
      <section className="bg-(--g-09090b) border border-(--g-27272a) rounded-xl p-4 space-y-3">
        <h3 className="text-sm font-semibold text-(--g-fafafa)">{tr("Change Password")}</h3>
        <p className="text-xs text-(--g-71717a)">{tr("Update your account password. You'll stay logged in after changing it.")}</p>

        {message && (
          <div className={`text-xs px-3 py-2 rounded-lg ${message.type === "success" ? "bg-emerald-900/20 border border-emerald-800/30 text-emerald-300" : "bg-red-900/20 border border-red-800/30 text-red-300"}`}>
            {message.text}
          </div>
        )}

        <div className="space-y-2.5">
          <div>
            <label className="text-[11px] font-medium text-(--g-a1a1aa) block mb-1">{tr("Current Password")}</label>
            <input
              type="password"
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              placeholder={tr("Enter current password")}
              className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-sm text-(--g-fafafa) placeholder-(--g-71717a) outline-none focus:border-(--g-52525b) transition"
            />
          </div>
          <div>
            <label className="text-[11px] font-medium text-(--g-a1a1aa) block mb-1">{tr("New Password")}</label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={tr("At least 6 characters")}
              className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-sm text-(--g-fafafa) placeholder-(--g-71717a) outline-none focus:border-(--g-52525b) transition"
            />
          </div>
          <div>
            <label className="text-[11px] font-medium text-(--g-a1a1aa) block mb-1">{tr("Confirm New Password")}</label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={tr("Re-enter new password")}
              className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-sm text-(--g-fafafa) placeholder-(--g-71717a) outline-none focus:border-(--g-52525b) transition"
            />
          </div>
        </div>

        <button
          onClick={handleChangePassword}
          disabled={saving || !oldPassword || !newPassword || !confirmPassword}
          className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition disabled:opacity-40"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Key className="w-3.5 h-3.5" />}
          {saving ? tr("Changing...") : tr("Change Password")}
        </button>
      </section>
    </div>
  );
}
