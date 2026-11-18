import React, { useState, useEffect } from "react";
import { useSearchParams, useNavigate, Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Lock, CheckCircle2, AlertCircle, KeyRound, ArrowRight } from "lucide-react";
import authService from "../../services/api/auth.service";

const setPasswordSchema = z
  .object({
    password: z
      .string()
      .min(8, "Password must be at least 8 characters long")
      .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
      .regex(/[a-z]/, "Password must contain at least one lowercase letter")
      .regex(/[0-9]/, "Password must contain at least one digit")
      .regex(/[^A-Za-z0-9]/, "Password must contain at least one special character"),
    confirmPassword: z.string().min(1, "Please confirm your password"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

type SetPasswordFormData = z.infer<typeof setPasswordSchema>;

const SetPassword: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const token = searchParams.get("token") || "";

  const [status, setStatus] = useState<"idle" | "loading" | "success" | "expired" | "invalid">("idle");
  const [errorMessage, setErrorMessage] = useState<string>("");

  useEffect(() => {
    if (!token || token.trim().length < 10) {
      setStatus("invalid");
      setErrorMessage("No valid activation token provided in the link.");
    }
  }, [token]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SetPasswordFormData>({
    resolver: zodResolver(setPasswordSchema),
    mode: "onTouched",
  });

  const onSubmit = async (data: SetPasswordFormData) => {
    try {
      setStatus("loading");
      setErrorMessage("");
      await authService.setPassword(token, data.password);
      setStatus("success");
      setTimeout(() => {
        navigate("/login", { replace: true });
      }, 3000);
    } catch (err: any) {
      const msg = err.response?.data?.message || "Failed to set password.";
      if (msg.toLowerCase().includes("expired")) {
        setStatus("expired");
        setErrorMessage(msg);
      } else if (msg.toLowerCase().includes("invalid")) {
        setStatus("invalid");
        setErrorMessage(msg);
      } else {
        setStatus("idle");
        setErrorMessage(msg);
      }
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-8 w-full max-w-md">
        {/* Header Icon */}
        <div className="w-12 h-12 bg-blue-100 rounded-2xl flex items-center justify-center mx-auto mb-4">
          <KeyRound size={22} className="text-blue-600" />
        </div>

        <h2 className="text-xl font-bold text-slate-800 text-center mb-1">Set Your Password</h2>
        <p className="text-sm text-slate-500 text-center mb-6">
          Activate your CPS Intranet account by creating a secure password.
        </p>

        {/* Success State */}
        {status === "success" && (
          <div className="text-center py-4">
            <div className="w-12 h-12 bg-emerald-100 rounded-full flex items-center justify-center mx-auto mb-3">
              <CheckCircle2 size={24} className="text-emerald-600" />
            </div>
            <h3 className="text-base font-bold text-slate-800 mb-1">Password Set Successfully!</h3>
            <p className="text-sm text-slate-500 mb-6">Your account is activated. Redirecting to login...</p>
            <Link
              to="/login"
              className="inline-flex items-center justify-center gap-2 w-full bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-sm font-bold transition-colors"
            >
              Go to Login <ArrowRight size={16} />
            </Link>
          </div>
        )}

        {/* Expired State */}
        {status === "expired" && (
          <div className="text-center py-4">
            <div className="w-12 h-12 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-3">
              <AlertCircle size={24} className="text-amber-600" />
            </div>
            <h3 className="text-base font-bold text-slate-800 mb-1">Activation Link Expired</h3>
            <p className="text-sm text-slate-500 mb-6">
              {errorMessage || "This set-password link has expired. Activation links are valid for 24 hours."}
            </p>
            <Link
              to="/login"
              className="block w-full bg-slate-800 hover:bg-slate-900 text-white py-2.5 rounded-xl text-sm font-bold transition-colors text-center"
            >
              Back to Login
            </Link>
          </div>
        )}

        {/* Invalid State */}
        {status === "invalid" && (
          <div className="text-center py-4">
            <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-3">
              <AlertCircle size={24} className="text-red-600" />
            </div>
            <h3 className="text-base font-bold text-slate-800 mb-1">Invalid Activation Link</h3>
            <p className="text-sm text-slate-500 mb-6">
              {errorMessage || "The activation link is malformed or invalid. Please request a new invite."}
            </p>
            <Link
              to="/login"
              className="block w-full bg-slate-800 hover:bg-slate-900 text-white py-2.5 rounded-xl text-sm font-bold transition-colors text-center"
            >
              Back to Login
            </Link>
          </div>
        )}

        {/* Active Form State */}
        {(status === "idle" || status === "loading") && (
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            {errorMessage && (
              <div
                role="alert"
                className="bg-red-50 border border-red-200 text-red-700 text-xs p-3 rounded-xl flex items-start gap-2"
              >
                <AlertCircle size={15} className="mt-0.5 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">New Password</label>
              <div className="relative">
                <input
                  type="password"
                  placeholder="Enter new password"
                  autoComplete="new-password"
                  {...register("password")}
                  className={`w-full bg-slate-50 border ${
                    errors.password ? "border-red-400 focus:ring-red-400" : "border-slate-200 focus:ring-blue-500"
                  } rounded-xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:bg-white transition-all`}
                />
                <Lock size={16} className="absolute right-3.5 top-3 text-slate-400" />
              </div>
              {errors.password && <p className="text-xs text-red-500 mt-1">{errors.password.message}</p>}
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm Password</label>
              <div className="relative">
                <input
                  type="password"
                  placeholder="Confirm new password"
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

            <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 text-[11px] text-slate-500 space-y-1">
              <p className="font-semibold text-slate-600">Password requirements:</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>At least 8 characters long</li>
                <li>One uppercase and one lowercase letter</li>
                <li>At least one number (0-9)</li>
                <li>At least one special character (!@#$%^&* etc.)</li>
              </ul>
            </div>

            <button
              type="submit"
              disabled={status === "loading"}
              className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-bold py-2.5 rounded-xl text-sm transition-colors shadow-sm mt-2 flex items-center justify-center gap-2"
            >
              {status === "loading" ? "Setting Password..." : "Set Password & Activate"}
            </button>

            <div className="text-center pt-2">
              <Link to="/login" className="text-xs text-slate-500 hover:text-blue-600 font-semibold transition-colors">
                ← Back to Login
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default SetPassword;
