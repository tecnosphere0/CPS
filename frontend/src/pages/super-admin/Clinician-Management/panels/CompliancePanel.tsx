import React, { useRef, useState } from "react";
import {
  ShieldCheck, Upload, Check, XCircle, Plus, FileText, Download,
  ChevronDown, ChevronUp, Settings, AlertCircle,
} from "lucide-react";
import {
  useClinicianCompliance,
  useClinicianComplianceGroups,
  useSaveClinicianDoc,
  useApproveClinicianDoc,
  useRejectClinicianDoc,
  useAssignComplianceGroups,
} from "../../../../hooks/useClinicianCompliance";
import { useDocumentGroups } from "../../../../hooks/useCompliance";
import { Btn, FormField, Spinner, StatusBadge } from "./shared";
import { clinicianService } from "../../../../services/api";
import { toast } from "sonner";
import { ModalShell } from "../../../../components/ui/ModalShell";
import { fmtDate } from "../../../../lib/formatters";
import {
  COMPLIANCE_ACCEPT, COMPLIANCE_FILE_HINT, complianceSections, hasCertificates, reviewedVersion, uploadProblem, waitingForReview, type ComplianceRow,
} from "../../../../lib/complianceDocuments";
import { ReviewModal } from "../../../../components/compliance/ReviewModal";
import { ComplianceCertificates } from "../../../../components/compliance/ComplianceCertificates";

interface CompliancePanelProps {
  clinicianId: string;
  canManage?: boolean;
}

interface UploadFormState {
  docName?: string;
  expiryDate?: string;
  notes?: string;
  docId?: string | null;
  docKey?: string;
}

export default function CompliancePanel({ clinicianId, canManage }: CompliancePanelProps) {
  const { data: complianceData, isLoading: docsLoading, error: loadError } = useClinicianCompliance(clinicianId);
  const { data: groupsData, isLoading: groupsLoading }   = useClinicianComplianceGroups(clinicianId);
  const { data: allGroupsData }                          = useDocumentGroups();

  const saveM    = useSaveClinicianDoc(clinicianId);
  const approveM = useApproveClinicianDoc(clinicianId);
  const rejectM  = useRejectClinicianDoc(clinicianId);
  const assignM  = useAssignComplianceGroups(clinicianId);

  const [uploadModal,    setUploadModal]    = useState<{ doc: ComplianceRow | null } | null>(null);
  const [review,         setReview]         = useState<{ mode: "approve" | "reject"; doc: ComplianceRow } | null>(null);
  const reviewing = review && waitingForReview(review.doc);
  const opened    = useRef<Record<string, string>>({});
  const [form,           setForm]           = useState<UploadFormState>({});
  const [file,           setFile]           = useState<File | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [assignModal,    setAssignModal]    = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [assignError,    setAssignError]    = useState("");

  const isLoading  = docsLoading || groupsLoading;
  const groups     = groupsData?.groups     || [];
  const checklist: ComplianceRow[] = complianceData?.checklist || [];
  const sections   = complianceSections(checklist, groups, complianceData?.docs);
  const allGroups  = allGroupsData?.groups  || allGroupsData?.data || [];

  /* ── Summary numbers: the required documents, as the percentage counts them ── */
  const approved    = checklist.filter((d) => d.status === "approved").length;
  const progressPct = complianceData?.percentage ?? 0;

  /* ── Helpers ── */
  const toggleGroup = (id: string) =>
    setExpandedGroups(prev => ({ ...prev, [id]: prev[id] === false ? true : false }));

  const isGroupExpanded = (id: string) => expandedGroups[id] !== false; // default open

  /* ── Assign modal ── */
  const openAssignModal = () => {
    setSelectedGroups(groups.map((g: any) => String(g._id)));
    setAssignError("");
    setAssignModal(true);
  };

  const submitAssign = async () => {
    setAssignError("");
    try {
      await assignM.mutateAsync({ groupIds: selectedGroups });
      toast.success("Groups assigned successfully");
      setAssignModal(false);
    } catch (e: any) {
      setAssignError(e?.response?.data?.message || "Failed to assign groups");
      toast.error(e?.response?.data?.message || "Failed to assign groups");
    }
  };

  const toggleGroupSelect = (id: string) => {
    const sid = String(id);
    setSelectedGroups(prev =>
      prev.includes(sid) ? prev.filter(x => x !== sid) : [...prev, sid]
    );
  };

  /* ── Upload ── */
  const openUpload = (doc: ComplianceRow | null) => {
    setForm({
      docName:    doc?.name || "",
      expiryDate: String(doc?.expiryDate ?? "").slice(0, 10),
      docId:      doc?.docId,
      docKey:     doc && !doc.other ? doc._id : undefined,
    });
    setFile(null);
    setUploadModal({ doc });
  };

  const submitUpload = async () => {
    if (!form.docName) return;
    const problem = file && uploadProblem(file, "", false);
    if (problem) { toast.error(problem); return; }
    try {
      await saveM.mutateAsync({
        docId: form.docId, file,
        data: {
          docName: form.docName,
          ...(form.docKey && { docKey: form.docKey }),
          ...(form.expiryDate && { expiryDate: form.expiryDate }),
          ...(form.notes && { notes: form.notes }),
        },
      });
      toast.success(file ? "Document uploaded successfully" : "Document saved");
      setUploadModal(null);
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "Failed to upload document");
    }
  };

  const openFile = async (docId: string, version = "") => {
    try {
      await clinicianService.openComplianceFile(clinicianId, docId);
      opened.current[docId] = version;
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "Failed to open the file");
    }
  };

  /* ── Loading state ── */
  if (isLoading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center">
        <Spinner cls="border-blue-600" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm font-semibold text-slate-500">
        {(loadError as any)?.response?.status === 403
          ? "You can see compliance for your own staff only."
          : "Failed to load compliance documents. Please try again."}
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5">

      {/* ── Header ── */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-50 flex items-center justify-center">
            <ShieldCheck size={18} className="text-emerald-600" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-800">Compliance Documents</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {groups.length > 0
                ? `${groups.length} group${groups.length !== 1 ? "s" : ""} assigned`
                : "No groups assigned yet"}
            </p>
          </div>
        </div>
        {canManage && (
          <div className="flex items-center gap-2">
            <Btn variant="outline" size="sm" onClick={openAssignModal}>
              <Settings size={13} /> Assign Groups
            </Btn>
            <Btn variant="outline" size="sm" onClick={() => openUpload(null)}>
              <Plus size={13} /> Add Doc
            </Btn>
          </div>
        )}
      </div>

      {/* ── Summary Stats ── */}
      <div className="grid grid-cols-3 gap-3">
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-center">
          <p className="text-xl font-extrabold text-slate-800">{checklist.length}</p>
          <p className="text-[11px] text-slate-500 font-semibold uppercase tracking-wide mt-0.5">Required</p>
        </div>
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
          <p className="text-xl font-extrabold text-emerald-700">{approved}</p>
          <p className="text-[11px] text-emerald-600 font-semibold uppercase tracking-wide mt-0.5">Approved</p>
        </div>
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-center">
          <p className="text-xl font-extrabold text-amber-700">{checklist.length - approved}</p>
          <p className="text-[11px] text-amber-600 font-semibold uppercase tracking-wide mt-0.5">Remaining</p>
        </div>
      </div>

      {/* ── Progress bar ── */}
      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Compliance Progress</p>
          <p className="text-sm font-extrabold text-slate-800">{progressPct}%</p>
        </div>
        <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-500 ${
              progressPct >= 80 ? "bg-emerald-500" : progressPct >= 50 ? "bg-amber-400" : "bg-red-400"
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* ── Documents: required, then those the groups add, then the rest ── */}
      {sections.length > 0 ? (
        <div className="space-y-3">
          {sections.map((section) => {
            const expanded = isGroupExpanded(section._id);
            const allDone  = section.approved === section.docs.length;

            return (
              <div key={section._id} className="border border-slate-200 rounded-xl overflow-hidden">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => toggleGroup(section._id)}
                  className="w-full flex items-center justify-between px-4 py-3 bg-slate-50 hover:bg-slate-100 transition-colors text-left"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-sm font-bold text-slate-700 truncate">{section.name}</span>
                    <span className={`text-[11px] px-2 py-0.5 rounded-full border font-semibold whitespace-nowrap ${
                      allDone
                        ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                        : "bg-white border-slate-200 text-slate-500"
                    }`}>
                      {section.approved}/{section.docs.length} approved
                    </span>
                  </div>
                  {expanded
                    ? <ChevronUp size={15} className="text-slate-400 shrink-0" />
                    : <ChevronDown size={15} className="text-slate-400 shrink-0" />
                  }
                </button>

                {expanded && (
                  <div className="divide-y divide-slate-100">
                    {section.docs.map((doc) => {
                      // With certificates, each certificate is reviewed instead of the document.
                      const waiting = hasCertificates(doc) && !doc.hasFile ? null : waitingForReview(doc);
                      return (
                        <div key={doc._id} className="px-4 py-3 hover:bg-slate-50 transition-colors">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-3 flex-1 min-w-[12rem]">
                              <div className="w-7 h-7 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">
                                <FileText size={13} className="text-slate-500" />
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-slate-800 break-words">{doc.name}</p>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  {[
                                    doc.uploadedAt ? `Uploaded ${fmtDate(doc.uploadedAt)}` : doc.status === "missing" && "Not uploaded",
                                    doc.expiryDate && `${doc.status === "expired" ? "Expired" : "Expires"} ${fmtDate(doc.expiryDate)}`,
                                    doc.noFileOnRecord && "No file on record",
                                    doc.renewal?.status === "uploaded" && "A renewal is waiting for review",
                                    doc.renewal?.status === "rejected" && "The renewal was rejected",
                                  ].filter(Boolean).join(" · ")}
                                </p>
                                {doc.rejectReason && (
                                  <p className="text-[11px] text-red-600 mt-0.5 italic break-words">Rejected: {doc.rejectReason}</p>
                                )}
                              </div>
                            </div>

                            <StatusBadge status={doc.expiring ? "expiring" : doc.status} />

                            <div className="flex flex-wrap items-center gap-1.5">
                              {doc.hasFile && (
                                <Btn variant="ghost" size="sm" onClick={() => openFile(doc.docId!, doc.version)}><Download size={12} /> View</Btn>
                              )}
                              {doc.renewal?.hasFile && (
                                <Btn variant="ghost" size="sm" onClick={() => openFile(doc.renewal!.docId, doc.renewal!.version)}><Download size={12} /> View renewal</Btn>
                              )}
                              {canManage && (
                                <>
                                  {(!hasCertificates(doc) || doc.hasFile) && (
                                    <Btn variant="ghost" size="sm" onClick={() => openUpload(doc)}><Upload size={12} /> Upload</Btn>
                                  )}
                                  {waiting && (
                                    <>
                                      <Btn variant="success" size="sm" onClick={() => setReview({ mode: "approve", doc })}>
                                        <Check size={12} /> Approve
                                      </Btn>
                                      <Btn variant="danger" size="sm" onClick={() => setReview({ mode: "reject", doc })}>
                                        <XCircle size={12} /> Reject
                                      </Btn>
                                    </>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                          {hasCertificates(doc) && (
                            <ComplianceCertificates clinicianId={clinicianId} entry={doc} canUpload={!!canManage} canReview={!!canManage} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-12">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
            <ShieldCheck size={22} className="text-slate-400" />
          </div>
          <p className="text-sm font-semibold text-slate-500">No documents are required for this clinician type</p>
        </div>
      )}

      {/* ══════════ ASSIGN GROUPS MODAL ══════════ */}
      {assignModal && (
        <ModalShell
          title="Assign Compliance Groups"
          onClose={() => setAssignModal(false)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setAssignModal(false)} cls="flex-1">
                Cancel
              </Btn>
              <Btn
                onClick={submitAssign}
                disabled={assignM.isPending}
                cls="flex-1"
              >
                {assignM.isPending ? <Spinner /> : <Check size={14} />} Save Groups
              </Btn>
            </>
          }
        >
          <p className="text-xs text-slate-500 mb-3">
            Select document groups to assign. They add documents to this clinician's list; which
            documents count towards the percentage is set in the document catalogue.
          </p>

          {assignError && (
            <div className="mb-3 p-3 rounded-xl bg-red-50 border border-red-200 flex items-center gap-2 text-sm text-red-700">
              <AlertCircle size={14} className="shrink-0" /> {assignError}
            </div>
          )}

          {allGroups.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-6">No document groups found.</p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {allGroups.map((g: any) => {
                const gid     = String(g._id || g.id);
                const checked = selectedGroups.includes(gid);
                const docCount = g.documents?.length ?? 0;
                return (
                  <label
                    key={gid}
                    className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                      checked
                        ? "border-blue-200 bg-blue-50"
                        : "border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleGroupSelect(gid)}
                      className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-slate-700 truncate">{g.name}</p>
                      <p className="text-[11px] text-slate-400">
                        {docCount} document{docCount !== 1 ? "s" : ""}
                        {g.active === false && " · Inactive"}
                      </p>
                    </div>
                    {checked && (
                      <Check size={14} className="text-blue-600 shrink-0" />
                    )}
                  </label>
                );
              })}
            </div>
          )}

          <p className="text-xs text-slate-400 mt-3">
            {selectedGroups.length} group{selectedGroups.length !== 1 ? "s" : ""} selected
          </p>
        </ModalShell>
      )}

      {/* ══════════ UPLOAD MODAL ══════════ */}
      {uploadModal && (
        <ModalShell
          title={uploadModal.doc ? `Update — ${uploadModal.doc.name}` : "Add Document"}
          onClose={() => setUploadModal(null)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setUploadModal(null)} cls="flex-1">
                Cancel
              </Btn>
              <Btn
                onClick={submitUpload}
                disabled={saveM.isPending || !form.docName}
                cls="flex-1"
              >
                {saveM.isPending ? <Spinner /> : <Check size={14} />} Save
              </Btn>
            </>
          }
        >
          {!uploadModal.doc && (
            <FormField
              label="Document name"
              value={form.docName}
              onChange={(v) => setForm((f) => ({ ...f, docName: v }))}
              required
            />
          )}
          {uploadModal.doc?.expirable !== false && (
            <FormField
              label="Expiry date"
              value={form.expiryDate}
              onChange={(v) => setForm((f) => ({ ...f, expiryDate: v }))}
              type="date"
            />
          )}
          <div>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">
              File
            </label>
            <input
              type="file"
              accept={COMPLIANCE_ACCEPT}
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="block w-full text-sm text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:bg-blue-50 file:text-blue-700 file:font-bold file:text-xs hover:file:bg-blue-100"
            />
            <p className="text-[11px] text-slate-500 mt-1.5">{COMPLIANCE_FILE_HINT}</p>
          </div>
          <FormField
            label="Notes"
            value={form.notes}
            onChange={(v) => setForm((f) => ({ ...f, notes: v }))}
            textarea
            rows={3}
          />
          {saveM.isError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 flex items-center gap-2 text-sm text-red-700">
              <AlertCircle size={14} className="shrink-0" />
              {(saveM.error as any)?.response?.data?.message || "Upload failed. Please try again."}
            </div>
          )}
        </ModalShell>
      )}

      {/* ══════════ APPROVE / REJECT ══════════ */}
      {review && reviewing && (
        <ReviewModal
          mode={review.mode} name={review.doc.name} expirable={review.doc.expirable} dateRequired={review.doc.dateRequired}
          expiryDate={reviewing.expiryDate}
          pending={approveM.isPending || rejectM.isPending}
          onApprove={(expiryDate) => approveM.mutateAsync({ docId: reviewing.docId, version: reviewedVersion(opened.current, reviewing.docId, reviewing.version), expiryDate })}
          onReject={(reason) => rejectM.mutateAsync({ docId: reviewing.docId, version: reviewedVersion(opened.current, reviewing.docId, reviewing.version), reason })}
          onClose={() => setReview(null)}
        />
      )}
    </div>
  );
}
