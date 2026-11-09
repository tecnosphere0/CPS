import axios, { AxiosInstance, AxiosError, InternalAxiosRequestConfig, AxiosResponse } from "axios";

export const API_BASE_URL: string =
  (import.meta.env.VITE_API_URL as string) || "http://localhost:5000/api";

export interface SessionData {
  token?: string | null;
  user?: Record<string, unknown> | null;
}

/** Sanitize user object to guarantee zero sensitive data or tokens stored in localStorage */
function sanitizeUserForStorage(user: Record<string, unknown>): Record<string, unknown> {
  const sanitized = { ...user };
  delete sanitized.token;
  delete sanitized.password;
  delete sanitized.password_hash;
  delete sanitized.passwordHash;
  delete sanitized.emailHash;
  delete sanitized.email_hash;
  delete sanitized.emailEncrypted;
  delete sanitized.email_encrypted;
  return sanitized;
}

export const storage = {
  // ZERO token storage in JavaScript: browser session is strictly authenticated via httpOnly cookie (AUTH 04)
  getToken: (): string | null => null,
  getUser: (): Record<string, unknown> | null => {
    try {
      const raw = localStorage.getItem("cps_user");
      return raw && raw !== "undefined" ? JSON.parse(raw) : null;
    } catch {
      localStorage.removeItem("cps_user");
      return null;
    }
  },
  setSession: ({ user }: SessionData): void => {
    // Delete any legacy token if present
    localStorage.removeItem("cps_token");
    if (user) {
      localStorage.setItem("cps_user", JSON.stringify(sanitizeUserForStorage(user)));
    }
  },
  clearSession: (): void => {
    localStorage.removeItem("cps_token");
    localStorage.removeItem("cps_user");
  },
};

// In-memory CSRF token storage (never written to localStorage/sessionStorage)
let inMemoryCsrfToken: string | null = null;
let csrfFetchPromise: Promise<string | null> | null = null;

export function setInMemoryCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

export async function getCsrfToken(forceRefresh = false): Promise<string | null> {
  if (inMemoryCsrfToken && !forceRefresh) {
    return inMemoryCsrfToken;
  }
  if (csrfFetchPromise && !forceRefresh) {
    return csrfFetchPromise;
  }

  csrfFetchPromise = (async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/auth/csrf-token`, {
        withCredentials: true,
      });
      if (res.data?.csrfToken) {
        inMemoryCsrfToken = res.data.csrfToken;
        return inMemoryCsrfToken;
      }
    } catch (err) {
      console.warn("[CSRF] Failed to fetch CSRF token", err);
    } finally {
      csrfFetchPromise = null;
    }
    return inMemoryCsrfToken;
  })();

  return csrfFetchPromise;
}

export const apiClient: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  headers: { "Content-Type": "application/json" },
  withCredentials: true,
});

function normalizeApiError(error: AxiosError | any): AxiosError | Error {
  const status = error.response?.status;
  const serverMessage = error.response?.data?.message;

  if (status === 503) {
    error.message = "Server unavailable";
    if (error.response && error.response.data) {
      error.response.data = {
        ...(error.response.data as Record<string, unknown>),
        message: "Server unavailable",
      };
    }
    return error;
  }

  if (!error.response) {
    error.message = "Server unavailable";
    return error;
  }

  if (serverMessage) {
    error.message = serverMessage;
  }

  return error;
}

apiClient.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  // Pure cookie sessions: httpOnly cookies are attached automatically by browser withCredentials.
  // We do NOT attach Authorization Bearer from storage.
  
  // Attach x-csrf-token for mutating requests (POST, PUT, PATCH, DELETE)
  const method = config.method?.toUpperCase();
  const mutatingMethods = ["POST", "PUT", "PATCH", "DELETE"];
  if (method && mutatingMethods.includes(method)) {
    let token = inMemoryCsrfToken;
    if (!token) {
      token = await getCsrfToken();
    }
    if (token && config.headers) {
      config.headers["x-csrf-token"] = token;
    }
  }

  if (config.data instanceof FormData && config.headers) {
    delete config.headers["Content-Type"];
  }
  return config;
});

apiClient.interceptors.response.use(
  (response: AxiosResponse) => {
    // If backend returns a new CSRF token in body or headers, update in-memory cache
    if (response.data?.csrfToken) {
      setInMemoryCsrfToken(response.data.csrfToken);
    }
    const headerCsrf = response.headers?.["x-csrf-token"];
    if (headerCsrf && typeof headerCsrf === "string") {
      setInMemoryCsrfToken(headerCsrf);
    }
    return response;
  },
  async (error: AxiosError | any) => {
    normalizeApiError(error);

    const originalRequest = error.config;
    // 1. Double-submit CSRF retry: if 403 CSRF_TOKEN_INVALID, re-fetch CSRF token once and retry once
    if (
      error.response?.status === 403 &&
      (error.response?.data?.code === "CSRF_TOKEN_INVALID" || error.response?.data?.code === "EBADCSRFTOKEN") &&
      originalRequest &&
      !originalRequest._csrfRetry
    ) {
      originalRequest._csrfRetry = true;
      const freshToken = await getCsrfToken(true);
      if (freshToken) {
        if (!originalRequest.headers) originalRequest.headers = {};
        originalRequest.headers["x-csrf-token"] = freshToken;
        return apiClient(originalRequest);
      }
    }

    // 2. 401 Unauthorized handling: clear session and redirect to /login?expired=1
    if (error.response?.status === 401) {
      const reqUrl = originalRequest?.url || "";
      // Do not redirect if the failure is from login credentials or lock-status check
      if (!reqUrl.includes("/auth/login") && !reqUrl.includes("/auth/lock-status")) {
        storage.clearSession();
        if (typeof window !== "undefined") {
          const currentPath = window.location.pathname;
          if (currentPath !== "/login" && !currentPath.startsWith("/login")) {
            window.location.href = "/login?expired=1";
          }
        }
      }
    }

    return Promise.reject(error);
  }
);

export default apiClient;
