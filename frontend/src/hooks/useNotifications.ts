// src/hooks/useNotifications.ts — Module 02 / CLI 13 (in-app notifications)
import { useQuery, useMutation, useQueryClient, UseQueryResult, UseMutationResult, keepPreviousData } from "@tanstack/react-query";
import { notificationAPI } from "../api/api";

export interface AppNotification {
  id: string;
  type: string;
  message?: string;
  read?: boolean;
  createdAt?: string;
  // Sync-failure (and similar) context fields — present where applicable.
  entityType?: string;
  entityId?: string;
  operation?: string;
  reason?: string;
  [key: string]: any;
}

const KEY = ["notifications"] as const;

export const useNotifications = (opts: { unread?: boolean; limit?: number } = {}): UseQueryResult<any, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: [...KEY, opts],
    queryFn: () =>
      notificationAPI
        .getAll({ ...(opts.unread ? { unread: "true" } : {}), ...(opts.limit ? { limit: opts.limit } : {}) })
        .then((r: { data: any }) => r.data),
    staleTime: 30_000,
  });

export const useMarkNotificationRead = (): UseMutationResult<any, Error, string> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => notificationAPI.markRead(id).then((r: { data: any }) => r.data),
    onSuccess: async () => await qc.invalidateQueries({ queryKey: KEY }),
  });
};

export const useMarkAllNotificationsRead = (): UseMutationResult<any, Error, void> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => notificationAPI.markAllRead().then((r: { data: any }) => r.data),
    onSuccess: async () => await qc.invalidateQueries({ queryKey: KEY }),
  });
};
