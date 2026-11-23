import React, { useState } from "react";
import { X, Mail, Send, Plus, Trash2, Check, FileText } from "lucide-react";
import { useSendMassEmail } from "../../../hooks/useEmail";
import { useEmailTemplates, useRenderEmailTemplate, EmailTemplate } from "../../../hooks/useEmailTemplates";
import { toast } from "sonner";

interface Contact {
  name?: string;
  email?: string;
  [key: string]: any;
}

interface MassEmailModalProps {
  entityType: string;
  entityId: string;
  contacts?: Contact[];
  /** Name of the entity this email is sent from — fills {{clientName}}. */
  entityName?: string;
  /** PCN/INT name for this entity — fills {{pcnName}} (value only; label stays configurable). */
  pcnName?: string;
  onClose: () => void;
}

interface Recipient {
  name: string;
  email: string;
  selected: boolean;
}

export default function MassEmailModal({ entityType, entityId, contacts = [], entityName, pcnName, onClose }: MassEmailModalProps) {
  const [subject,    setSubject]    = useState<string>("");
  const [body,       setBody]       = useState<string>("");
  const [recipients, setRecipients] = useState<Recipient[]>(
    contacts.filter(c => c.email).map(c => ({ name: c.name || "", email: c.email || "", selected: true }))
  );
  const [custom, setCustom] = useState<{ name: string; email: string }>({ name: "", email: "" });
  const [sent,   setSent]   = useState<boolean>(false);
  const [templateId, setTemplateId] = useState<string>("");

  // ✅ React Query
  const sendEmail = useSendMassEmail();

  // CLI 08 — Email Templates: select a template to prefill subject/body with merge
  // fields resolved. The direct-compose (no template) path is untouched.
  const { data: tplData } = useEmailTemplates();
  const templates: EmailTemplate[] = tplData?.templates || [];
  const renderTemplate = useRenderEmailTemplate();

  const applyTemplate = async (id: string) => {
    setTemplateId(id);
    if (!id) return;
    try {
      const resolved = await renderTemplate.mutateAsync({
        id,
        context: {
          // Resolve client + PCN/INT name from the entity this email is sent from,
          // and the date now. {{contactName}} is intentionally left unresolved so the
          // send step personalizes it per recipient.
          clientName: entityName || "",
          pcnName: pcnName || "",
          date: new Date().toISOString().slice(0, 10),
        },
      });
      setSubject(resolved.subject || "");
      setBody(resolved.body || "");
    } catch (e: any) {
      toast.error(e?.response?.data?.message || e.message || "Failed to apply template");
    }
  };

  const toggle    = (i: number) => setRecipients(prev => prev.map((r, idx) => idx === i ? {...r, selected: !r.selected} : r));
  const addCustom = () => {
    if (!custom.email.includes("@")) return;
    setRecipients(prev => [...prev, { ...custom, selected: true }]);
    setCustom({ name: "", email: "" });
  };

  const handleSend = async () => {
    const valid = recipients.filter(r => r.selected && r.email);
    if (!subject.trim() || !body.trim() || valid.length === 0) return;
    try {
      await sendEmail.mutateAsync({ entityType, entityId, data: { subject, body, recipients: valid } });
      setSent(true);
      setTimeout(onClose, 1500);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl border border-slate-200 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-blue-50 flex items-center justify-center"><Mail size={15} className="text-blue-600" /></div>
            <h3 className="text-[15px] font-bold text-slate-800">Mass Email</h3>
          </div>
          <button onClick={onClose} aria-label="Close dialog" className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"><X size={16} /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5 [scrollbar-width:thin]">
          <div>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 block">Recipients ({recipients.filter(r => r.selected).length} selected)</label>
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              {recipients.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-4">No contacts with email. Add below.</p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-36 overflow-y-auto [scrollbar-width:thin]">
                  {recipients.map((r, i) => (
                    <label key={i} className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 cursor-pointer">
                      <input type="checkbox" checked={r.selected} onChange={() => toggle(i)} className="w-3.5 h-3.5 accent-blue-600" />
                      <div className="flex-1 min-w-0">
                        <span className="text-[12px] font-semibold text-slate-700">{r.name || "—"}</span>
                        <span className="text-[11px] text-slate-400 ml-2">{r.email}</span>
                      </div>
                      <button onClick={(e) => { e.preventDefault(); setRecipients(p => p.filter((_, idx) => idx !== i)); }} className="text-slate-300 hover:text-red-400 transition-colors"><Trash2 size={12} /></button>
                    </label>
                  ))}
                </div>
              )}
              <div className="px-4 py-3 bg-slate-50 border-t border-slate-100 flex gap-2">
                <input value={custom.name} onChange={e => setCustom(c => ({...c, name: e.target.value}))} placeholder="Name"
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white focus:outline-none focus:border-blue-400 transition-all" />
                <input value={custom.email} onChange={e => setCustom(c => ({...c, email: e.target.value}))} placeholder="Email address"
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white focus:outline-none focus:border-blue-400 transition-all" />
                <button onClick={addCustom} className="px-2.5 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-all"><Plus size={13} /></button>
              </div>
            </div>
          </div>
          {templates.length > 0 && (
            <div>
              <label htmlFor="mass-email-template" className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">
                <span className="inline-flex items-center gap-1"><FileText size={11} /> Use a template (optional)</span>
              </label>
              <select
                id="mass-email-template"
                value={templateId}
                onChange={e => applyTemplate(e.target.value)}
                disabled={renderTemplate.isPending}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-[13px] text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all"
              >
                <option value="">— No template (compose directly) —</option>
                {templates.map(t => (
                  <option key={String(t._id || t.id)} value={String(t._id || t.id)}>{t.name} ({t.scope})</option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-400">Selecting a template fills Subject and Message with merge fields resolved. You can still edit before sending.</p>
            </div>
          )}
          <div>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Subject *</label>
            <input value={subject} onChange={e => setSubject(e.target.value)} placeholder="Email subject…"
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-[13px] text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all" />
          </div>
          <div>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Message *</label>
            <textarea value={body} onChange={e => setBody(e.target.value)} rows={8} placeholder="Email body (HTML is supported)…"
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-[13px] text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all resize-none font-mono" />
          </div>
        </div>

        <div className="px-6 pb-5 pt-3 border-t border-slate-100 flex gap-3 shrink-0">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-slate-200 text-[13px] font-semibold text-slate-600 hover:bg-slate-50 transition-all">Cancel</button>
          <button onClick={handleSend}
            disabled={sendEmail.isPending || sent || !subject.trim() || !body.trim() || recipients.filter(r => r.selected).length === 0}
            className={`flex-1 py-2.5 rounded-xl text-white text-[13px] font-semibold flex items-center justify-center gap-2 transition-all ${sent ? "bg-green-500" : "bg-blue-600 hover:bg-blue-700 disabled:opacity-50"}`}>
            {sent ? <><Check size={14} /> Sent!</>
              : sendEmail.isPending ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              : <><Send size={14} /> Send to {recipients.filter(r => r.selected).length} recipients</>}
          </button>
        </div>
      </div>
    </div>
  );
}
