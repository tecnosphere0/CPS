// src/hooks/useEmailTemplates.ts — Module 02 / CLI 08 (Email Templates)
import { useQuery, useMutation, useQueryClient, UseQueryResult, UseMutationResult, keepPreviousData } from "@tanstack/react-query";
import { emailTemplateAPI } from "../api/api";

export type EmailTemplateScope = "PCN" | "Practice" | "Surgery";

export interface EmailTemplate {
  _id?: string;
  id?: string;
  name: string;
  scope: EmailTemplateScope;
  subject: string;
  body: string;
  createdBy?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

const templatesKey = (scope?: string) => ["email-templates", scope || "all"] as const;

/* GET — list (optionally filtered by scope) */
export const useEmailTemplates = (scope?: EmailTemplateScope): UseQueryResult<any, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: templatesKey(scope),
    queryFn: () =>
      emailTemplateAPI.getAll(scope ? { scope } : undefined).then((r: { data: any }) => r.data),
    staleTime: 30_000,
  });

/* POST — create */
export const useCreateEmailTemplate = (): UseMutationResult<any, Error, Partial<EmailTemplate>> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<EmailTemplate>) =>
      emailTemplateAPI.create(data as Record<string, unknown>).then((r: { data: any }) => r.data),
    onSuccess: async () => await qc.invalidateQueries({ queryKey: ["email-templates"] }),
  });
};

/* PUT — update */
export const useUpdateEmailTemplate = (): UseMutationResult<any, Error, { id: string; data: Partial<EmailTemplate> }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<EmailTemplate> }) =>
      emailTemplateAPI.update(id, data as Record<string, unknown>).then((r: { data: any }) => r.data),
    onSuccess: async () => await qc.invalidateQueries({ queryKey: ["email-templates"] }),
  });
};

/* DELETE */
export const useDeleteEmailTemplate = (): UseMutationResult<any, Error, string> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      emailTemplateAPI.delete(id).then((r: { data: any }) => r.data),
    onSuccess: async () => await qc.invalidateQueries({ queryKey: ["email-templates"] }),
  });
};

export interface RenderContext {
  clientName?: string;
  pcnName?: string;
  contactName?: string;
  date?: string;
}

/* POST — render a template against a client/contact context */
export const useRenderEmailTemplate = (): UseMutationResult<any, Error, { id: string; context: RenderContext }> =>
  useMutation({
    mutationFn: ({ id, context }: { id: string; context: RenderContext }) =>
      emailTemplateAPI.render(id, context as Record<string, unknown>).then((r: { data: any }) => r.data),
  });
