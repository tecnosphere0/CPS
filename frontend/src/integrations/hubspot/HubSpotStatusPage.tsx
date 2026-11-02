import React, { useEffect, useState } from "react";
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle
} from "../../components/ui/Card";
import { Badge } from "../../components/ui/Badge";
import {
  CheckCircle2, XCircle, RefreshCw, AlertTriangle, AlertCircle,
  PlayCircle, Settings, Clock, Loader2, Inbox, ArrowRight
} from "lucide-react";

// ---------------------------------------------------------------------------
// Status meta — single source of truth for color/icon/copy per connection state
// ---------------------------------------------------------------------------
const STATUS_META: Record<
  string,
  { label: string; icon: React.ElementType; ring: string; iconColor: string; dot: string }
> = {
  connected: {
    label: "Connected",
    icon: CheckCircle2,
    ring: "ring-emerald-100",
    iconColor: "text-emerald-600 bg-emerald-50",
    dot: "bg-emerald-500",
  },
  not_configured: {
    label: "Not configured",
    icon: Settings,
    ring: "ring-slate-100",
    iconColor: "text-slate-500 bg-slate-100",
    dot: "bg-slate-400",
  },
  configuration_error: {
    label: "Configuration error",
    icon: AlertTriangle,
    ring: "ring-amber-100",
    iconColor: "text-amber-600 bg-amber-50",
    dot: "bg-amber-500",
  },
  api_error: {
    label: "Connection error",
    icon: XCircle,
    ring: "ring-rose-100",
    iconColor: "text-rose-600 bg-rose-50",
    dot: "bg-rose-500",
  },
};

function relativeTime(iso: string) {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}

function Skeleton() {
  return (
    <div className="animate-pulse space-y-4">
      <div className="h-16 rounded-lg bg-slate-100" />
      <div className="grid grid-cols-3 gap-3">
        <div className="h-20 rounded-lg bg-slate-100" />
        <div className="h-20 rounded-lg bg-slate-100" />
        <div className="h-20 rounded-lg bg-slate-100" />
      </div>
    </div>
  );
}

export default function HubSpotStatusPage() {
  const [statusData, setStatusData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const fetchStatus = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${import.meta.env.VITE_API_URL || "/api"}/hubspot/status`);
      const data = await res.json();
      setStatusData(data);
    } catch (err) {
      console.error(err);
      setStatusData({ status: "api_error", error: "Couldn't reach the sync service. Check your connection and try again." });
    } finally {
      setLoading(false);
    }
  };

  const handleRetryDeadLetter = async () => {
    setRetrying(true);
    setRetryError(null);
    try {
      const res = await fetch(`${import.meta.env.VITE_API_URL || "/api"}/hubspot/jobs/all/retry`, {
        method: "POST",
      });
      if (res.ok) {
        await fetchStatus();
      } else {
        setRetryError("Retry failed. The jobs stayed in the dead-letter queue.");
      }
    } catch (err) {
      console.error(err);
      setRetryError("Retry failed. The jobs stayed in the dead-letter queue.");
    } finally {
      setRetrying(false);
    }
  };

  useEffect(() => {
    fetchStatus();
  }, []);

  const meta = STATUS_META[statusData?.status] ?? STATUS_META.api_error;
  const StatusIcon = meta.icon;
  const stats = statusData?.stats;

  const pipelineStages = [
    { key: "pending", label: "Pending", value: stats?.pending, icon: Clock, tone: "text-slate-700 bg-white border-slate-200" },
    { key: "processing", label: "Processing", value: stats?.processing, icon: Loader2, tone: "text-blue-700 bg-blue-50 border-blue-100" },
    { key: "deadLetter", label: "Dead-letter", value: stats?.deadLetter, icon: AlertCircle, tone: "text-rose-700 bg-rose-50 border-rose-100" },
  ];

  return (
    <div className="max-w-full mx-auto space-y-6">
      {/* Page header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">HubSpot integration</h1>
          <p className="text-sm text-slate-500 mt-0.5">Connection health and sync queue for CPS &rarr; HubSpot</p>
        </div>
        <button
          onClick={fetchStatus}
          disabled={loading}
          className="flex items-center gap-2 text-sm font-medium text-slate-700 hover:text-slate-900 bg-white border border-slate-200 px-3 py-2 rounded-lg shadow-sm hover:shadow transition disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Direction-of-sync notice */}
      <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
        <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 flex-shrink-0" />
        <p className="text-sm text-amber-800 leading-relaxed">
          <span className="font-semibold">One-way sync, Phase 1.</span> Approved PCNs, practices, and contacts flow
          from CPS into HubSpot only. Edits made directly in HubSpot will not sync back to CPS.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Connection status</CardTitle>
          <CardDescription>Live state of the HubSpot API connection and the sync job queue</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <Skeleton />
          ) : (
            <div className="space-y-5">
              {/* Status hero */}
              <div className={`flex items-center justify-between p-4 rounded-lg bg-white ring-1 ${meta.ring}`}>
                <div className="flex items-center gap-4">
                  <div className={`h-11 w-11 rounded-full flex items-center justify-center ${meta.iconColor}`}>
                    <StatusIcon className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold text-slate-900">{meta.label}</h3>
                      <Badge className={`${meta.dot} bg-opacity-10`}>
                        <span className={`inline-block h-1.5 w-1.5 rounded-full mr-1.5 ${meta.dot}`} />
                        {statusData?.status === "connected" ? "Active" : "Attention needed"}
                      </Badge>
                    </div>
                    {statusData?.lastSync ? (
                      <p className="text-xs text-slate-500 mt-0.5">
                        Last sync {relativeTime(statusData.lastSync)} &middot;{" "}
                        {new Date(statusData.lastSync).toLocaleString()}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-400 mt-0.5">No sync has run yet</p>
                    )}
                  </div>
                </div>
              </div>

              {statusData?.error && (
                <div className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 p-3">
                  <AlertCircle className="w-4 h-4 text-rose-600 mt-0.5 flex-shrink-0" />
                  <div className="text-sm">
                    <p className="font-semibold text-rose-800">Status error</p>
                    <p className="text-rose-700 mt-0.5">{statusData.error}</p>
                  </div>
                </div>
              )}

              {/* Job pipeline */}
              {stats && (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">Job queue</p>
                  <div className="flex items-stretch gap-2">
                    {pipelineStages.map((stage, i) => (
                      <React.Fragment key={stage.key}>
                        <div className={`flex-1 rounded-lg border p-4 text-center relative ${stage.tone}`}>
                          <stage.icon className="h-4 w-4 mx-auto mb-2 opacity-70" />
                          <p className="text-2xl font-bold leading-none">{stage.value ?? 0}</p>
                          <p className="text-xs font-medium mt-1.5 opacity-80">{stage.label}</p>
                          {stage.key === "deadLetter" && stats.deadLetter > 0 && (
                            <button
                              onClick={handleRetryDeadLetter}
                              disabled={retrying}
                              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-rose-700 hover:text-rose-900 disabled:opacity-50"
                              title="Retry all dead-letter jobs"
                            >
                              <PlayCircle className={`w-3.5 h-3.5 ${retrying ? "animate-spin" : ""}`} />
                              {retrying ? "Retrying…" : "Retry all"}
                            </button>
                          )}
                        </div>
                        {i < pipelineStages.length - 1 && (
                          <ArrowRight className="h-4 w-4 text-slate-300 self-center flex-shrink-0" />
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                  {retryError && (
                    <p className="text-xs text-rose-600 mt-2">{retryError}</p>
                  )}
                </div>
              )}

              {!stats && statusData?.status === "connected" && (
                <div className="flex flex-col items-center justify-center text-center py-8 text-slate-400">
                  <Inbox className="h-8 w-8 mb-2" />
                  <p className="text-sm">No jobs have run through the queue yet.</p>
                </div>
              )}

              {stats?.latestError && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <p className="text-xs font-semibold text-slate-600 mb-1">Latest queue error</p>
                  <p className="text-xs font-mono text-slate-500 truncate">{stats.latestError}</p>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}