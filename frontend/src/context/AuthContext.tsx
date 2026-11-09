import { useCallback, useEffect, ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAppDispatch, useAppSelector } from "../hooks/redux";
import { clearSession, setSession, updateUser } from "../slices/authSlice";
import { authService, storage, getCsrfToken, setInMemoryCsrfToken } from "../services/api";
import { QK } from "../lib/queryKeys";

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider = ({ children }: AuthProviderProps) => {
  const dispatch = useAppDispatch();
  const queryClient = useQueryClient();

  useEffect(() => {
    let isMounted = true;
    // Prime CSRF token in memory
    getCsrfToken().catch(() => {});

    // Hydrate session from httpOnly cookie on initial load (AUTH 04)
    authService
      .getMe()
      .then((res: any) => {
        if (!isMounted) return;
        const user = res.data?.user || res.data;
        storage.setSession({ user });
        dispatch(setSession({ token: null, user }));
        queryClient.setQueryData(QK.ME as any, { success: true, user });
      })
      .catch(() => {
        if (!isMounted) return;
        storage.clearSession();
        dispatch(clearSession());
      });

    return () => {
      isMounted = false;
    };
  }, [dispatch, queryClient]);

  return <>{children}</>;
};

export interface AuthContextType {
  user: any;
  token: string | null;
  loading: boolean;
  isAuthenticated: boolean;
  login: (
    email: string,
    password: string,
    recaptchaToken?: string,
    rememberMe?: boolean
  ) => Promise<{
    token: string;
    redirectTo?: string;
    mustChangePassword?: boolean;
  }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<any>;
}

export const useAuth = (): AuthContextType => {
  const dispatch = useAppDispatch();
  const queryClient = useQueryClient();
  const { user, token, initialized } = useAppSelector((state: any) => state.auth);

  const login = useCallback(
    async (
      email: string,
      password: string,
      recaptchaToken?: string,
      rememberMe?: boolean
    ): Promise<{ token: string; redirectTo?: string; mustChangePassword?: boolean }> => {
      const { data } = await authService.login(email, password, recaptchaToken, rememberMe);
      if (data.csrfToken) {
        setInMemoryCsrfToken(data.csrfToken);
      }
      const nextSession = { token: null, user: data.user };
      storage.setSession(nextSession);
      dispatch(setSession(nextSession));
      queryClient.setQueryData(QK.ME as any, { success: true, user: data.user });
      return {
        token: (data.token as string) || "",
        redirectTo: data.user.redirectTo as string | undefined,
        mustChangePassword: !!(data.user.mustChangePassword),
      };
    },
    [dispatch, queryClient]
  );

  const logout = useCallback(async () => {
    try {
      await authService.logout();
    } catch {}
    storage.clearSession();
    dispatch(clearSession());
    queryClient.removeQueries({ queryKey: QK.ME as any });
  }, [dispatch, queryClient]);

  const refreshUser = useCallback(async () => {
    try {
      const { data } = (await authService.getMe()) as any;
      const user = data.user || data;
      storage.setSession({ user });
      dispatch(updateUser(user));
      queryClient.setQueryData(QK.ME as any, { success: true, user });
      return user;
    } catch (error) {
      storage.clearSession();
      dispatch(clearSession());
      throw error;
    }
  }, [dispatch, queryClient]);

  return {
    user,
    token,
    loading: !initialized,
    isAuthenticated: !!user,
    login,
    logout,
    refreshUser,
  };
};


