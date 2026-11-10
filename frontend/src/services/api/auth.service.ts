import apiClient from "./client";
import { AxiosResponse, AxiosRequestConfig } from "axios";

export interface AuthLoginResponse {
  token?: string;
  csrfToken?: string;
  user: Record<string, unknown>;
}

export interface LockStatusResponse {
  locked: boolean;
  blockedUntil: string | null;
  retryAfterSeconds: number;
}

export interface CaptchaConfigResponse {
  provider: "google_recaptcha_v3" | "cloudflare_turnstile" | "hcaptcha" | "mock";
  siteKey: string;
  required: boolean;
}

export interface UserData {
  id?: string;
  email?: string;
  [key: string]: unknown;
}

export const authService = {
  login: (
    email: string,
    password: string,
    recaptchaToken?: string,
    rememberMe?: boolean
  ): Promise<AxiosResponse<AuthLoginResponse>> =>
    apiClient.post("/auth/login", { email, password, recaptchaToken, rememberMe }),

  getLockStatus: (): Promise<AxiosResponse<LockStatusResponse>> => apiClient.get("/auth/lock-status"),

  getCaptchaConfig: (): Promise<AxiosResponse<CaptchaConfigResponse>> => apiClient.get("/auth/captcha-config"),

  logout: (): Promise<AxiosResponse<void>> => apiClient.post("/auth/logout"),

  getMe: (): Promise<AxiosResponse<UserData>> => apiClient.get("/auth/me"),

  changePassword: (
    payload: string | { currentPassword?: string; oldPassword?: string; newPassword: string },
    config?: AxiosRequestConfig
  ): Promise<AxiosResponse<any>> =>
    apiClient.put(
      "/auth/change-password",
      typeof payload === "string" ? { newPassword: payload } : payload,
      config
    ),

  getAllUsers: (): Promise<AxiosResponse<UserData[]>> => apiClient.get("/auth/users"),

  getUserById: (id: string | number): Promise<AxiosResponse<UserData>> => apiClient.get(`/auth/users/${id}`),

  createUser: (data: Partial<UserData>): Promise<AxiosResponse<UserData>> => apiClient.post("/auth/users", data),

  updateUser: (id: string | number, data: Partial<UserData>): Promise<AxiosResponse<UserData>> => apiClient.put(`/auth/users/${id}`, data),

  deactivateUser: (id: string | number): Promise<AxiosResponse<any>> => apiClient.patch(`/auth/users/${id}/deactivate`),

  reactivateUser: (id: string | number): Promise<AxiosResponse<any>> => apiClient.patch(`/auth/users/${id}/reactivate`),

  deleteUser: (id: string | number): Promise<AxiosResponse<any>> => apiClient.patch(`/auth/users/${id}/deactivate`),

  anonymiseUser: (id: string | number): Promise<AxiosResponse<void>> => apiClient.post(`/auth/users/${id}/gdpr`),

  adminChangeUserPassword: (id: string | number, password: string): Promise<AxiosResponse<void>> =>
    apiClient.put(`/auth/users/${id}/password`, { password }),

  setPassword: (token: string, password: string): Promise<AxiosResponse<{ success: boolean; message: string }>> =>
    apiClient.post("/auth/set-password", { token, password }),
};

export default authService;
