import React, { useState, useEffect, useRef, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { GoogleReCaptchaProvider, useGoogleReCaptcha } from "react-google-recaptcha-v3";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useAuth } from "../../context/AuthContext";
import { authService } from "../../services/api";
import ForceChangePassword from "./ForceChangePassword";

const loginSchema = z.object({
  email: z.string().trim().min(1, "Email is required").email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
  rememberMe: z.boolean().default(false),
});

type LoginFormInput = z.input<typeof loginSchema>;
type LoginFormData = z.output<typeof loginSchema>;

interface LoginFormProps {
  captchaConfig?: { provider: string; siteKey: string; required: boolean } | null;
}

// Official CPS logo assets in frontend/public/ (core-prescribing-logo.png)
const LOGO_SRC = "/core-prescribing-logo.png  ";

const CpsLogo: React.FC<{ variant?: "chip" | "plain"; className?: string }> = ({
  variant = "plain",
  className = "",
}) => {
  const [failed, setFailed] = useState(false);

  if (failed) return null;

  return (
    <div className={`inline-flex items-center ${className}`}>
      <img
        src={LOGO_SRC}
        alt="Core Prescribing Solutions Logo"
        className="h-20 w-20 object-contain shrink-0"
        onError={() => setFailed(true)}
      />
    </div>
  );
};

const LoginForm: React.FC<LoginFormProps> = ({ captchaConfig: initialConfig }) => {
  const { login } = useAuth();
  const navigate = useNavigate();
  let executeRecaptcha: any;
  try {
    const recaptcha = useGoogleReCaptcha();
    executeRecaptcha = recaptcha.executeRecaptcha;
  } catch {
    executeRecaptcha = undefined;
  }

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isRateLimited, setIsRateLimited] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [captchaConfig, setCaptchaConfig] = useState(initialConfig);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaError, setCaptchaError] = useState("");
  const captchaWidgetIdRef = useRef<string | number | null>(null);

  // ── Force change password state ───────────────────────────────
  const [showForceChange, setShowForceChange] = useState(false);
  const [tempToken, setTempToken] = useState("");
  const [pendingRedirect, setPendingRedirect] = useState("");

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors: formErrors },
  } = useForm<LoginFormInput, unknown, LoginFormData>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: "",
      password: "",
      rememberMe: false,
    },
    mode: "onTouched",
  });

  // Poll server lock status (source of truth across tabs and page reloads)
  const checkLockStatus = useCallback(async () => {
    try {
      const res = await authService.getLockStatus();
      if (res.data?.locked) {
        setIsRateLimited(true);
        setCountdown(res.data.retryAfterSeconds);
        setError("Too many failed login attempts.");
      } else if (isRateLimited) {
        setIsRateLimited(false);
        setCountdown(0);
        setError("");
      }
    } catch {
      // Non-blocking network check
    }
  }, [isRateLimited]);

  // Check on mount and on window focus (syncs tabs)
  useEffect(() => {
    checkLockStatus();
    authService.getCaptchaConfig().then((res) => setCaptchaConfig(res.data)).catch(() => {});
    const handleFocus = () => {
      checkLockStatus();
      authService.getCaptchaConfig().then((res) => setCaptchaConfig(res.data)).catch(() => {});
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [checkLockStatus]);

  useEffect(() => {
    if (isRateLimited && countdown > 0) {
      timerRef.current = setInterval(() => {
        setCountdown((c) => {
          if (c <= 1) {
            if (timerRef.current) clearInterval(timerRef.current);
            // Verify with server that lockout is actually released
            checkLockStatus();
            return 0;
          }
          return c - 1;
        });
      }, 1000);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isRateLimited, countdown, checkLockStatus]);

  // ── Render real Cloudflare Turnstile / hCaptcha widgets (AUTH 05) ──────────
  // reCAPTCHA v3 (invisible) and mock are handled in onSubmit; these two providers
  // need an interactive widget that produces a token for the login request.
  useEffect(() => {
    const provider = captchaConfig?.provider;
    const siteKey = captchaConfig?.siteKey;
    const needsWidget =
      !!captchaConfig?.required &&
      (provider === "cloudflare_turnstile" || provider === "hcaptcha");
    if (!needsWidget || !siteKey) return;

    let cancelled = false;
    const container = document.getElementById("captcha-container");
    if (!container) return;

    const onToken = (token: string) => { if (!cancelled) { setCaptchaToken(token); setCaptchaError(""); } };
    const onExpire = () => { if (!cancelled) setCaptchaToken(""); };
    const onErr = () => { if (!cancelled) { setCaptchaToken(""); setCaptchaError("Verification failed. Please try again."); } };

    const loadScript = (src: string, id: string) =>
      new Promise<void>((resolve, reject) => {
        if (document.getElementById(id)) { resolve(); return; }
        const s = document.createElement("script");
        s.id = id; s.src = src; s.async = true; s.defer = true;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error("captcha script failed to load"));
        document.head.appendChild(s);
      });

    const waitFor = (getter: () => any, tries = 30): Promise<any> =>
      new Promise((resolve, reject) => {
        const tick = (n: number) => {
          const v = getter();
          if (v) return resolve(v);
          if (n <= 0) return reject(new Error("captcha global not available"));
          setTimeout(() => tick(n - 1), 100);
        };
        tick(tries);
      });

    const render = async () => {
      try {
        if (provider === "cloudflare_turnstile") {
          await loadScript("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", "cf-turnstile-script");
          const ts = await waitFor(() => (window as any).turnstile);
          if (cancelled) return;
          container.innerHTML = "";
          captchaWidgetIdRef.current = ts.render(container, {
            sitekey: siteKey,
            callback: onToken,
            "expired-callback": onExpire,
            "error-callback": onErr,
          });
        } else if (provider === "hcaptcha") {
          await loadScript("https://js.hcaptcha.com/1/api.js?render=explicit", "hcaptcha-script");
          const hc = await waitFor(() => (window as any).hcaptcha);
          if (cancelled) return;
          container.innerHTML = "";
          captchaWidgetIdRef.current = hc.render(container, {
            sitekey: siteKey,
            callback: onToken,
            "expired-callback": onExpire,
            "error-callback": onErr,
          });
        }
      } catch {
        if (!cancelled) setCaptchaError("Could not load the verification challenge. Check your connection and retry.");
      }
    };
    render();

    return () => {
      cancelled = true;
      const w = captchaWidgetIdRef.current;
      try {
        if (provider === "cloudflare_turnstile" && (window as any).turnstile && w !== null) (window as any).turnstile.remove(w);
        if (provider === "hcaptcha" && (window as any).hcaptcha && w !== null) (window as any).hcaptcha.reset(w);
      } catch { /* widget already gone */ }
      captchaWidgetIdRef.current = null;
    };
  }, [captchaConfig?.provider, captchaConfig?.siteKey, captchaConfig?.required]);

  const fmtCountdown = (secs: number) => {
    const m = Math.floor(secs / 60).toString().padStart(2, "0");
    const s = (secs % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
  };

  const onSubmit = async (data: LoginFormData) => {
    if (isRateLimited) return;

    // Gate: interactive providers must have produced a token before we submit.
    const activeProvider = captchaConfig?.provider;
    const requiresWidgetToken =
      !!captchaConfig?.required &&
      (activeProvider === "cloudflare_turnstile" || activeProvider === "hcaptcha");
    if (requiresWidgetToken && !captchaToken) {
      setCaptchaError("Please complete the verification challenge.");
      return;
    }

    setLoading(true);
    setError("");

    try {
      let recaptchaToken: string | undefined = undefined;
      if (captchaConfig?.required) {
        if (executeRecaptcha && captchaConfig.provider === "google_recaptcha_v3") {
          recaptchaToken = await executeRecaptcha("login");
        } else if (captchaConfig.provider === "mock") {
          recaptchaToken = captchaToken || "valid-mock-token";
        } else if (captchaToken) {
          recaptchaToken = captchaToken;
        }
      }

      const result = await login(data.email, data.password, recaptchaToken, data.rememberMe);
      if (result.mustChangePassword) {
        toast.success("Login successful. Please change your password.");
        setTempToken(result.token);
        setPendingRedirect(result.redirectTo || "");
        setShowForceChange(true);
      } else {
        toast.success("Logged in successfully");
        navigate(result.redirectTo || "/dashboard");
      }
    } catch (err: any) {
      const status = err.response?.status;
      const message = err.response?.data?.message || err.message || "Invalid email or password";

      if (err.response?.data?.captchaRequired || err.response?.data?.code === "CAPTCHA_REQUIRED") {
        setCaptchaConfig((prev) => ({
          provider: prev?.provider || "mock",
          siteKey: prev?.siteKey || "",
          required: true,
        }));
      }

      // Show ONLY one error message (inline alert). No redundant toast.error on login failure.
      if (status === 429) {
        const retrySecs = err.response?.data?.retryAfterSeconds || 900;
        setIsRateLimited(true);
        setCountdown(retrySecs);
        setError(message);
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  };

  const needsWidgetToken =
    !!captchaConfig?.required &&
    (captchaConfig?.provider === "cloudflare_turnstile" || captchaConfig?.provider === "hcaptcha");

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Nunito:wght@300;400;500;600;700;800&family=Playfair+Display:wght@600;700&display=swap');
        .fn { font-family: 'Nunito', sans-serif; }
        .fp { font-family: 'Playfair Display', serif; }
        .blob { animation: float 8s ease-in-out infinite; }
        .blob-1 { animation-delay: 0s; } .blob-2 { animation-delay: -3s; } .blob-3 { animation-delay: -5s; }
        @keyframes float { 0%,100%{transform:translateY(0) scale(1);} 50%{transform:translateY(-28px) scale(1.05);} }
        .grid-overlay { background-image:linear-gradient(rgba(255,255,255,0.04) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,0.04) 1px,transparent 1px); background-size:48px 48px; }
        .shiny::after { content:""; position:absolute; top:0; left:-150%; width:150%; height:100%; background:linear-gradient(90deg,rgba(255,255,255,0) 0%,rgba(255,255,255,0.75) 50%,rgba(255,255,255,0) 100%); animation:shine 3.5s linear infinite; }
        .shiny { position:relative; display:inline-block; overflow:hidden; }
        @keyframes shine { 0%{left:-150%;} 100%{left:150%;} }
        .ndot { animation:pdot 2s ease-in-out infinite; }
        @keyframes pdot { 0%,100%{opacity:1;transform:scale(1);} 50%{opacity:0.5;transform:scale(0.8);} }
        .spinner { width:18px;height:18px;border:2.5px solid rgba(255,255,255,0.35);border-top-color:#fff;border-radius:50%;animation:spin 0.7s linear infinite; }
        @keyframes spin { to{transform:rotate(360deg);} }
        .btn-shine::after { content:'';position:absolute;inset:0;background:linear-gradient(135deg,rgba(255,255,255,0.12) 0%,transparent 100%); }
        .ci:focus { border-color:#2563eb!important;box-shadow:0 0 0 3px rgba(37,99,235,0.1)!important;background:#fff!important;outline:none!important; }
        .ci:disabled { opacity:0.5; cursor:not-allowed; }
        .eye-btn:focus-visible { outline:2px solid #2563eb; outline-offset:2px; border-radius:6px; }
        .shake { animation:shake 0.4s ease-in-out; }
        @keyframes shake { 0%,100%{transform:translateX(0)} 20%{transform:translateX(-6px)} 40%{transform:translateX(6px)} 60%{transform:translateX(-4px)} 80%{transform:translateX(4px)} }
        .countdown-ring { animation: ring-pulse 1s ease-in-out infinite; }
        @keyframes ring-pulse { 0%,100%{box-shadow:0 0 0 0 rgba(239,68,68,0.3);} 50%{box-shadow:0 0 0 8px rgba(239,68,68,0);} }
        /* Short screens: hide the stat cards so the left panel never overflows */
        @media (max-height: 780px) { .hide-short { display: none; } }
        @media (prefers-reduced-motion: reduce) {
          .blob, .shiny::after, .ndot, .spinner, .shake, .countdown-ring { animation: none; }
        }
      `}</style>

      {/* ── Force Change Password Modal ── */}
      {showForceChange && (
        <ForceChangePassword
          token={tempToken}
          onDone={() => {
            setShowForceChange(false);
            navigate(pendingRedirect);
          }}
        />
      )}

      {/* Fixed to the viewport: the left panel can never be stretched by a tall form.
          100dvh is used when supported, h-screen is the fallback. */}
      <div className="fn flex h-screen overflow-hidden bg-gray-50" style={{ height: "100dvh" }}>
        {/* LEFT PANEL */}
        <div
          className="hidden lg:flex lg:w-1/2 relative overflow-hidden flex-col justify-between p-10 xl:p-12"
          style={{
            backgroundColor: "#1d4ed8",
            backgroundImage: "url('https://i.pinimg.com/1200x/64/1c/ac/641cac9f98694e52723708948353b2f9.jpg')",
            backgroundSize: "cover",
            backgroundPosition: "center",
          }}
        >
          <div className="absolute inset-0 z-10" style={{ background: "linear-gradient(155deg,rgba(37,99,235,0.8) 0%,rgba(29,78,216,0.8) 40%,rgba(59,130,246,0.8) 70%,rgba(30,64,175,0.8) 100%)" }} />
          <div className="blob blob-1 absolute z-20 rounded-full opacity-15" style={{ width: 380, height: 380, background: "#bfdbfe", top: -80, right: -60, filter: "blur(60px)" }} />
          <div className="blob blob-2 absolute z-20 rounded-full opacity-15" style={{ width: 260, height: 260, background: "#93c5fd", bottom: 80, left: -40, filter: "blur(60px)" }} />
          <div className="blob blob-3 absolute z-20 rounded-full opacity-15" style={{ width: 200, height: 200, background: "#dbeafe", top: "40%", left: "30%", filter: "blur(60px)" }} />
          <div className="grid-overlay absolute inset-0 z-20" />

          {/* Top: logo */}
          <div className="relative z-30">
            <CpsLogo variant="chip" className="h-20" />
          </div>

          {/* Bottom: headline, copy, stats */}
          <div className="relative z-30">
            <h1 className="fp text-4xl font-bold text-white leading-tight mb-5 tracking-tight" style={{ textShadow: "0 2px 4px rgba(0,0,0,0.5)" }}>
              Delivering <em className="italic text-blue-200">clinical excellence</em> across primary care.
            </h1>
            <p className="text-white text-base leading-relaxed mb-8 max-w-sm" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.4)" }}>
              The CPS Intranet gives your team secure, centralised access to rota management, staff records, compliance tools, and PCN performance dashboards.
            </p>
            <div className="hide-short flex gap-3">
              {[
                { number: "25+",  label: "Years combined NHS experience" },
                { number: "PCNs", label: "Nationwide network supported" },
                { number: "100%", label: "Managed pharmacist model" },
              ].map((s, i) => (
                <div key={i} className="flex-1 rounded-2xl p-4" style={{ background: "rgba(255,255,255,0.10)", border: "1px solid rgba(255,255,255,0.15)", backdropFilter: "blur(12px)" }}>
                  <div className="fp text-3xl font-bold text-blue-200 leading-none mb-1" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.4)" }}>{s.number}</div>
                  <div className="text-white text-xs leading-snug font-medium tracking-wide" style={{ opacity: 0.85, textShadow: "0 1px 3px rgba(0,0,0,0.4)" }}>{s.label}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* RIGHT PANEL: scrolls on its own if the screen is short */}
        <div className="flex-1 h-full overflow-y-auto bg-white relative">
          <div className="absolute inset-0 pointer-events-none" style={{ background: "radial-gradient(ellipse 80% 60% at 70% 10%,rgba(37,99,235,0.04) 0%,transparent 60%)" }} />
          <div className="min-h-full flex flex-col items-center px-5 sm:px-8 md:px-12 py-8 relative z-10">
            <div className="w-full max-w-md my-auto">

              <div className="flex items-center justify-center mb-8 lg:hidden">
                <CpsLogo className="h-14" />
              </div>

              <div className="mb-6">
                <div className="w-12 h-1 rounded mb-3" style={{ background: "linear-gradient(90deg,#2563eb,#bfdbfe)" }} />
                <h2 className="fp text-3xl sm:text-4xl font-bold text-gray-900 mb-2 tracking-tight">Welcome back</h2>
                <p className="text-slate-500 text-sm sm:text-base">Sign in to your CPS Intranet account</p>
              </div>

              {/* Error banner: takes no space until there is a message */}
              <div aria-live="assertive" className={error ? "mb-4" : ""}>
                {error ? (
                  <div
                    role="alert"
                    className={`w-full px-4 py-3 rounded-xl border shake transition-all duration-200 ${
                      isRateLimited ? "bg-orange-50 border-orange-200" : "bg-red-50 border-red-200"
                    } flex items-start gap-3`}
                  >
                    {isRateLimited ? (
                      <svg aria-hidden="true" className="w-4 h-4 text-orange-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                      </svg>
                    ) : (
                      <svg aria-hidden="true" className="w-4 h-4 text-red-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                    )}
                    <div className="flex-1">
                      <p className={`text-sm font-semibold ${isRateLimited ? "text-orange-700" : "text-red-700"}`}>{error}</p>
                      {isRateLimited && countdown > 0 && (
                        <div className="flex items-center gap-2 mt-2">
                          <div className="w-2 h-2 rounded-full bg-orange-500 countdown-ring" />
                          <p className="text-xs text-orange-600 font-mono font-bold">Try again in {fmtCountdown(countdown)}</p>
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>

              <form onSubmit={handleSubmit(onSubmit)} noValidate>
                {/* Email */}
                <div className="mb-5">
                  <label htmlFor="login-email" className="block text-xs font-bold text-slate-700 mb-2 uppercase tracking-widest">Email Address</label>
                  <div className="relative">
                    <input
                      id="login-email"
                      {...register("email")}
                      type="email"
                      autoComplete="username"
                      disabled={isRateLimited}
                      aria-invalid={formErrors.email ? "true" : "false"}
                      aria-describedby={formErrors.email ? "login-email-error" : undefined}
                      placeholder="you@coreprescribing.co.uk"
                      className={`ci w-full pl-4 pr-11 py-3 border ${
                        formErrors.email ? "border-red-300" : "border-slate-200"
                      } rounded-xl text-sm text-slate-800 bg-slate-50 placeholder-slate-400 transition-all duration-200`}
                    />
                    <svg aria-hidden="true" className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                    </svg>
                  </div>
                  {formErrors.email && (
                    <p id="login-email-error" className="text-xs text-red-500 mt-1 font-medium">{formErrors.email.message}</p>
                  )}
                </div>

                {/* Password */}
                <div className="mb-5">
                  <label htmlFor="login-password" className="block text-xs font-bold text-slate-700 mb-2 uppercase tracking-widest">Password</label>
                  <div className="relative">
                    <input
                      id="login-password"
                      {...register("password")}
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      disabled={isRateLimited}
                      aria-invalid={formErrors.password ? "true" : "false"}
                      aria-describedby={formErrors.password ? "login-password-error" : undefined}
                      placeholder="Enter your password"
                      className={`ci w-full pl-4 pr-11 py-3 border ${
                        formErrors.password ? "border-red-300" : "border-slate-200"
                      } rounded-xl text-sm text-slate-800 bg-slate-50 placeholder-slate-400 transition-all duration-200`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      disabled={isRateLimited}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      aria-pressed={showPassword}
                      className="eye-btn absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-blue-600 transition-colors bg-transparent border-none cursor-pointer flex items-center disabled:cursor-not-allowed"
                    >
                      {showPassword ? (
                        <svg aria-hidden="true" width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.878 9.878L3 3m6.878 6.878L21 21" />
                        </svg>
                      ) : (
                        <svg aria-hidden="true" width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                        </svg>
                      )}
                    </button>
                  </div>
                  {formErrors.password && (
                    <p id="login-password-error" className="text-xs text-red-500 mt-1 font-medium">{formErrors.password.message}</p>
                  )}
                </div>

                {/* Remember me + Forgot password */}
                <div className="flex items-center justify-between mb-6">
                  <div className="flex items-center gap-2">
                    <input
                      id="login-remember"
                      {...register("rememberMe")}
                      type="checkbox"
                      disabled={isRateLimited}
                      className="w-4 h-4 cursor-pointer accent-blue-600"
                    />
                    <label htmlFor="login-remember" className="text-sm text-slate-500 cursor-pointer font-medium">Remember me</label>
                  </div>
                  <Link to="/forgot-password" className="text-sm text-blue-600 font-semibold hover:text-blue-800 hover:underline transition-colors">
                    Forgot password?
                  </Link>
                </div>

                {/* CAPTCHA Widget Slot (AUTH 05 / R7) */}
                {captchaConfig?.required && (
                  <div className="my-3 p-3 bg-slate-50 border border-slate-200 rounded-xl">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-semibold text-slate-700">Security Verification</span>
                      <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded">
                        {captchaConfig.provider}
                      </span>
                    </div>
                    {captchaConfig.provider === "mock" && (
                      <div className="text-xs text-blue-600 bg-blue-50 p-2 rounded border border-blue-100 flex items-center gap-2">
                        <span className="font-medium">Dev/Mock Verification active</span>
                      </div>
                    )}
                    {(captchaConfig.provider === "cloudflare_turnstile" || captchaConfig.provider === "hcaptcha") && (
                      <>
                        {!captchaConfig.siteKey && (
                          <div className="text-xs text-amber-700 bg-amber-50 p-2 rounded border border-amber-200">
                            Verification is enabled but not configured. Please contact your administrator.
                          </div>
                        )}
                        {/* Real provider widget mounts here (AUTH 05) */}
                        <div
                          id="captcha-container"
                          className="mt-2 flex justify-center min-h-[72px] overflow-x-auto [&>*]:max-w-full"
                        />
                        {captchaError && (
                          <p className="mt-2 text-xs font-medium text-red-600">{captchaError}</p>
                        )}
                        {needsWidgetToken && !captchaToken && !captchaError && captchaConfig.siteKey && (
                          <p className="mt-1.5 text-[11px] text-slate-500">
                            Complete the verification above to enable sign in.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Submit */}
                <button
                  type="submit"
                  disabled={loading || isRateLimited || (needsWidgetToken && !captchaToken)}
                  className="btn-shine w-full py-3.5 text-white rounded-xl font-bold text-base tracking-wide relative overflow-hidden transition-all duration-150 disabled:opacity-70 disabled:cursor-not-allowed hover:enabled:-translate-y-px"
                  style={{
                    background: isRateLimited
                      ? "linear-gradient(135deg,#9ca3af 0%,#6b7280 100%)"
                      : "linear-gradient(135deg,#2563eb 0%,#1d4ed8 100%)",
                    boxShadow: loading || isRateLimited ? "none" : "0 4px 14px rgba(37,99,235,0.3)",
                  }}
                >
                  <div className="flex items-center justify-center gap-2 relative z-10">
                    {loading ? (
                      <>
                        <div className="spinner" />
                        <span>Signing in…</span>
                      </>
                    ) : isRateLimited ? (
                      <>
                        <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                        </svg>
                        <span>Locked ({fmtCountdown(countdown)})</span>
                      </>
                    ) : (
                      <>
                        <span>Sign In</span>
                        <svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                        </svg>
                      </>
                    )}
                  </div>
                </button>

                <div className="flex items-center gap-3 my-7 text-slate-400 text-xs font-semibold tracking-widest">
                  <div className="flex-1 h-px bg-slate-200" />
                  OR
                  <div className="flex-1 h-px bg-slate-200" />
                </div>

                <div className="text-center px-4 py-4 bg-blue-50 border border-blue-100 rounded-xl text-sm text-slate-500">
                  Don't have access?{" "}
                  <a href="mailto:admin@coreprescribingsolutions.co.uk" className="text-blue-600 font-bold hover:underline">
                    Contact your administrator
                  </a>
                </div>
              </form>

              <div className="mt-10 text-center">
                <span className="shiny text-xs font-semibold text-slate-400 uppercase tracking-widest">Powered by TecnoSphere</span>
                {captchaConfig?.provider === "google_recaptcha_v3" && (
                  <p className="text-[10px] text-slate-400 mt-3">
                    This site is protected by reCAPTCHA and the Google{" "}
                    <a href="https://policies.google.com/privacy" className="underline" target="_blank" rel="noreferrer">
                      Privacy Policy
                    </a>{" "}
                    and{" "}
                    <a href="https://policies.google.com/terms" className="underline" target="_blank" rel="noreferrer">
                      Terms of Service
                    </a>{" "}
                    apply.
                  </p>
                )}
                <div className="flex justify-center mt-4">
                  <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-100 rounded-full px-4 py-1.5">
                    <div className="ndot w-2 h-2 rounded-full bg-blue-600" />
                    <span className="text-xs text-emerald-800 font-bold tracking-wide">NHS Primary Care Partner</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

// Provider-agnostic CAPTCHA wrapper (AUTH 05 / R7)
const Login: React.FC = () => {
  const [config, setConfig] = useState<{ provider: string; siteKey: string; required: boolean } | null>(null);

  useEffect(() => {
    authService.getCaptchaConfig()
      .then((res) => setConfig(res.data))
      .catch(() => setConfig({ provider: "mock", siteKey: "", required: false }));
  }, []);

  if (config?.provider === "google_recaptcha_v3" && config.siteKey) {
    return (
      <GoogleReCaptchaProvider reCaptchaKey={config.siteKey}>
        <LoginForm captchaConfig={config} />
      </GoogleReCaptchaProvider>
    );
  }

  return <LoginForm captchaConfig={config} />;
};

export default Login;