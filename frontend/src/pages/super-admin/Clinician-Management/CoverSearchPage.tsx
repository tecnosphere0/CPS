import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { clinicianService } from "../../../services/api/clinicianService";
import { canSeeCoverSearch, canSeeCombinedLeaveBalance } from "../../../config/clinicianRoleVisibility";
import { buildCoverSearchParams } from "../../../lib/availability";
import { useAppSelector } from "../../../hooks/redux";

/**
 * CLN 11/05/06 — Ops cover search + entity access/take-off + combined leave balance.
 * Management/ops only (hidden from clinician; the API also 403s).
 */
export default function CoverSearchPage() {
  const role = useAppSelector((s: any) => s.auth?.user?.role) || "";
  const [filters, setFilters] = useState<any>({ system: "", day: "", from: "", to: "", type: "", cppe: "", workstream: "" });
  const [entity, setEntity] = useState<any>({ entityType: "practice", entityId: "" });

  const params = buildCoverSearchParams(filters);
  const cover = useQuery({
    queryKey: ["cover-search", params],
    queryFn: () => clinicianService.coverSearch(params).then((r) => r.data),
    enabled: canSeeCoverSearch(role),
  });

  const access = useQuery({
    queryKey: ["entity-access", entity],
    queryFn: () => clinicianService.getEntityAccess(entity.entityType, entity.entityId).then((r) => r.data),
    enabled: canSeeCoverSearch(role) && !!entity.entityId,
  });
  const combined = useQuery({
    queryKey: ["combined-leave", entity],
    queryFn: () => clinicianService.getCombinedLeaveBalance(entity.entityType, entity.entityId).then((r) => r.data),
    enabled: canSeeCombinedLeaveBalance(role) && !!entity.entityId,
  });

  if (!canSeeCoverSearch(role)) {
    return <div className="p-6 text-sm text-slate-500">You do not have access to cover search.</div>;
  }

  const set = (k: string) => (e: any) => setFilters((f: any) => ({ ...f, [k]: e.target.value }));
  const results = cover.data?.clinicians || [];

  return (
    <div className="space-y-5">
      <h1 className="text-lg font-bold text-slate-800">Cover search &amp; access</h1>

      {/* Cover search */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <input aria-label="Filter by clinical system" placeholder="System (EMIS…)" value={filters.system} onChange={set("system")} className="px-3 py-2 rounded-xl border border-slate-200 text-sm" />
          <input aria-label="Filter by day" placeholder="Day (Tue)" value={filters.day} onChange={set("day")} className="px-3 py-2 rounded-xl border border-slate-200 text-sm" />
          <input type="time" aria-label="Available from (time)" title="Available from" value={filters.from} onChange={set("from")} className="px-3 py-2 rounded-xl border border-slate-200 text-sm" />
          <input type="time" aria-label="Available to (time)" title="Available to" value={filters.to} onChange={set("to")} className="px-3 py-2 rounded-xl border border-slate-200 text-sm" />
          <select aria-label="Filter by clinician type" value={filters.type} onChange={set("type")} className="px-3 py-2 rounded-xl border border-slate-200 text-sm">
            <option value="">Any type</option><option value="pharmacist">Pharmacist</option><option value="technician">Technician</option><option value="ip">IP</option>
          </select>
          <select aria-label="Filter by CPPE status" value={filters.cppe} onChange={set("cppe")} className="px-3 py-2 rounded-xl border border-slate-200 text-sm">
            <option value="">Any CPPE</option><option value="enrolled">Enrolled</option><option value="completed">Completed</option><option value="exempt">Exempt</option>
          </select>
          <input aria-label="Filter by workstream" placeholder="Workstream (SMR…)" value={filters.workstream} onChange={set("workstream")} className="px-3 py-2 rounded-xl border border-slate-200 text-sm" />
        </div>
        <button onClick={() => cover.refetch()} className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-bold">
          {cover.isFetching ? "Searching…" : "Search"}
        </button>
        <div className="rounded-xl border border-slate-100 divide-y">
          {results.length === 0 ? (
            <div className="p-3 text-sm text-slate-400">No matching clinicians.</div>
          ) : results.map((c: any) => (
            <div key={c.id} className="p-3 flex items-center justify-between text-sm">
              <span className="font-semibold text-slate-800">{c.fullName}</span>
              <span className="text-slate-500">{c.clinicianType} · {
                (c.availability?.ranges || []).length
                  ? c.availability.ranges.map((r: any) => `${r.day} ${r.from || ""}${r.to ? "–" + r.to : ""}`.trim()).join(", ")
                  : ((c.availability?.days || []).join(", ") || "—")
              }</span>
            </div>
          ))}
        </div>
      </div>

      {/* Entity access + take-off + combined leave */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap gap-2 items-center">
          <select aria-label="Entity type" value={entity.entityType} onChange={(e) => setEntity((x: any) => ({ ...x, entityType: e.target.value }))} className="px-3 py-2 rounded-xl border border-slate-200 text-sm">
            <option value="practice">Practice / Surgery</option><option value="pcn">PCN</option>
          </select>
          <input aria-label="Entity id" placeholder="Entity id" value={entity.entityId} onChange={(e) => setEntity((x: any) => ({ ...x, entityId: e.target.value }))} className="px-3 py-2 rounded-xl border border-slate-200 text-sm" />
        </div>

        {access.data && (
          <div className="grid lg:grid-cols-2 gap-3">
            <div>
              <h4 className="text-xs font-bold text-slate-500 uppercase mb-1">Has access</h4>
              {(access.data.access || []).length === 0 ? <p className="text-sm text-slate-400">None.</p> :
                access.data.access.map((a: any) => <div key={a.clinicianId} className="text-sm text-slate-700">{a.clinicianName} — {(a.systemAccess || []).map((s: any) => s.system).join(", ") || "—"}</div>)}
            </div>
            <div>
              <h4 className="text-xs font-bold text-red-500 uppercase mb-1">Demobilisation take-off list</h4>
              {(access.data.takeOff || []).length === 0 ? <p className="text-sm text-slate-400">None.</p> :
                access.data.takeOff.map((t: any) => <div key={t.clinicianId} className="text-sm text-slate-700">{t.clinicianName}</div>)}
            </div>
          </div>
        )}

        {canSeeCombinedLeaveBalance(role) && combined.data && (
          <div>
            <h4 className="text-xs font-bold text-slate-500 uppercase mb-1">Combined leave balance ({combined.data.clinicians} clinicians)</h4>
            <div className="flex flex-wrap gap-4 text-sm text-slate-700">
              {(combined.data.combined || []).map((b: any) => (
                <span key={b.contract}><b>{b.contract}</b>: {b.remaining}/{b.total} left ({b.used} used)</span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
