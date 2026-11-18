import React, { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { KeyRound, Lock, CheckCircle2, AlertCircle, ShieldCheck } from "lucide-react";
import authService from "../../services/api/auth.service";

const changePasswordFormSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required"),
    newPassword: z
      .string()
      .min(8, "New password must be at least 8 characters long")
      .regex(/[A-Z]/, "Must contain at least one uppercase letter")
      .regex(/[a-z]/, "Must contain at least one lowercase letter")
      .regex(/[0-9]/, "Must contain at least one digit")
      .regex(/[^A-Za-z0-9]/, "Must contain at least one special character"),
    confirmPassword: z.string().min(1, "Please confirm your new password"),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "New passwords do not match",
    path: ["confirmPassword"],
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: "New password must be different from your current password",
    path: ["newPassword"],
  });

type ChangePasswordFormData = z.infer<typeof changePasswordFormSchema>;

const ChangePasswordPage: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ChangePasswordFormData>({
    resolver: zodResolver(changePasswordFormSchema),
    mode: "onTouched",
  });

  const onSubmit = async (data: ChangePasswordFormData) => {
    try {
      setLoading(true);
      setErrorMessage(null);
      setSuccessMessage(null);

      await authService.changePassword({
        currentPassword: data.currentPassword,
        newPassword: data.newPassword,
      });

      setSuccessMessage("Password changed successfully. Your new password is now active.");
      reset();
    } catch (err: any) {
      const msg =
        err.response?.data?.message || "Failed to change password. Please check your current password.";
      setErrorMessage(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-6 max-w-2xl mx-auto space-y-6">
      {/* Page Header */}
      <div>
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center text-blue-600">
            <KeyRound size={20} />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-800">Change Password</h1>
            <p className="text-xs text-slate-500">
              Update your account password. Choose a strong, unique password.
            </p>
          </div>
        </div>
      </div>

      {/* Main Form Card */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5">
        {successMessage && (
          <div
            role="status"
            className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs p-3.5 rounded-xl flex items-start gap-2.5"
          >
            <CheckCircle2 size={16} className="mt-0.5 text-emerald-600 shrink-0" />
            <div className="flex-1">
              <p className="font-semibold">{successMessage}</p>
            </div>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="bg-red-50 border border-red-200 text-red-800 text-xs p-3.5 rounded-xl flex items-start gap-2.5"
          >
            <AlertCircle size={16} className="mt-0.5 text-red-600 shrink-0" />
            <div className="flex-1">
              <p className="font-semibold">{errorMessage}</p>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {/* Current Password */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Current Password
            </label>
            <div className="relative">
              <input
                type="password"
                placeholder="Enter current password"
                autoComplete="current-password"
                {...register("currentPassword")}
                className={`w-full bg-slate-50 border ${
                  errors.currentPassword
                    ? "border-red-400 focus:ring-red-400"
                    : "border-slate-200 focus:ring-blue-500"
                } rounded-xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:bg-white transition-all`}
              />
              <Lock size={16} className="absolute right-3.5 top-3 text-slate-400" />
            </div>
            {errors.currentPassword && (
              <p className="text-xs text-red-500 mt-1">{errors.currentPassword.message}</p>
            )}
          </div>

          <div className="border-t border-slate-100 pt-4 space-y-4">
            {/* New Password */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                New Password
              </label>
              <div className="relative">
                <input
                  type="password"
                  placeholder="Enter new password"
                  autoComplete="new-password"
                  {...register("newPassword")}
                  className={`w-full bg-slate-50 border ${
                    errors.newPassword
                      ? "border-red-400 focus:ring-red-400"
                      : "border-slate-200 focus:ring-blue-500"
                  } rounded-xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:bg-white transition-all`}
                />
                <Lock size={16} className="absolute right-3.5 top-3 text-slate-400" />
              </div>
              {errors.newPassword && (
                <p className="text-xs text-red-500 mt-1">{errors.newPassword.message}</p>
              )}
            </div>

            {/* Confirm New Password */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Confirm New Password
              </label>
              <div className="relative">
                <input
                  type="password"
                  placeholder="Re-enter new password"
                  autoComplete="new-password"
                  {...register("confirmPassword")}
                  className={`w-full bg-slate-50 border ${
                    errors.confirmPassword
                      ? "border-red-400 focus:ring-red-400"
                      : "border-slate-200 focus:ring-blue-500"
                  } rounded-xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:bg-white transition-all`}
                />
                <Lock size={16} className="absolute right-3.5 top-3 text-slate-400" />
              </div>
              {errors.confirmPassword && (
                <p className="text-xs text-red-500 mt-1">{errors.confirmPassword.message}</p>
              )}
            </div>
          </div>

          {/* Password Requirements helper */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 text-xs text-slate-500 space-y-1.5">
            <div className="flex items-center gap-1.5 text-slate-700 font-semibold">
              <ShieldCheck size={14} className="text-blue-600" />
              <span>Password Security Requirements</span>
            </div>
            <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-slate-600">
              <li>Minimum 8 characters</li>
              <li>At least one uppercase and one lowercase letter</li>
              <li>At least one number (0-9)</li>
              <li>At least one special character (!@#$%^&* etc.)</li>
              <li>Must be different from your current password</li>
            </ul>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={loading}
              className="bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-bold px-6 py-2.5 rounded-xl text-sm transition-colors shadow-sm flex items-center justify-center gap-2"
            >
              {loading ? "Updating Password..." : "Update Password"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default ChangePasswordPage;
