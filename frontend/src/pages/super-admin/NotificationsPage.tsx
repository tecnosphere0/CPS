import React, { useMemo, useState } from "react";
import { Bell, Check, CheckCheck, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import DataTable from "../../components/ui/DataTable";
import {
  useNotifications,
  useMarkNotificationRead,
  useMarkAllNotificationsRead,
  AppNotification,
} from "../../hooks/useNotifications";

const timeAgo = (iso?: string): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString();
};

export function NotificationsPage() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const { data, isLoading, isFetching } = useNotifications({ unread: unreadOnly, limit: 200 });
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();

  const notifications: AppNotification[] = data?.notifications || [];
  const unreadCount: number = data?.unreadCount ?? 0;

  const handleMark = async (n: AppNotification) => {
    try { await markRead.mutateAsync(n.id); }
    catch (e: any) { toast.error(e?.response?.data?.message || e.message || "Failed to mark read"); }
  };

  const handleMarkAll = async () => {
    try { const r = await markAll.mutateAsync(); toast.success(`Marked ${r?.count ?? 0} read`); }
    catch (e: any) { toast.error(e?.response?.data?.message || e.message || "Failed to mark all read"); }
  };

  const relatedEntity = (n: AppNotification): string => {
    if (!n.entityType && !n.entityId) return "";
    const op = n.operation ? ` · ${n.operation}` : "";
    return `${n.entityType || ""} ${n.entityId || ""}${op}`.trim();
  };

  const columns = useMemo(() => [
    {
      id: "message",
      header: "Notification",
      render: (row: AppNotification) => (
        <div className="flex items-start gap-2.5">
          <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${row.type === "hubspot_sync_failure" ? "bg-red-50 text-red-600" : "bg-blue-50 text-blue-600"}`}>
            {row.type === "hubspot_sync_failure" ? <AlertTriangle size={14} /> : <Bell size={14} />}
          </div>
          <div className="min-w-0">
            <p className={`text-sm ${row.read ? "text-slate-500" : "font-semibold text-slate-800"}`}>{row.message || row.type}</p>
            <p className="text-[11px] text-slate-400 font-mono">{row.type}</p>
          </div>
        </div>
      ),
    },
    {
      id: "entity",
      header: "Related",
      render: (row: AppNotification) => {
        const e = relatedEntity(row);
        return e ? <span className="text-xs text-slate-500">{e}</span> : <span className="text-slate-300">—</span>;
      },
      hideOnMobile: true,
    },
    {
      id: "time",
      header: "When",
      render: (row: AppNotification) => <span className="text-xs text-slate-500">{timeAgo(row.createdAt)}</span>,
    },
    {
      id: "status",
      header: "Status",
      render: (row: AppNotification) =>
        row.read
          ? <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-500"><Check size={10} /> Read</span>
          : <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">Unread</span>,
    },
    {
      id: "actions",
      header: "",
      headerClassName: "px-4 py-3 w-16",
      cellClassName: "px-4 py-3 align-top",
      render: (row: AppNotification) =>
        row.read ? null : (
          <button
            onClick={() => handleMark(row)}
            aria-label={`Mark notification "${row.message || row.type}" as read`}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <Check size={15} />
          </button>
        ),
    },
  ], []);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center text-white"><Bell size={18} /></div>
          <div>
            <h1 className="text-lg font-bold text-slate-800">Notifications</h1>
            <p className="text-xs text-slate-400">
              {unreadCount > 0 ? `${unreadCount} unread` : "All caught up"}
            </p>
          </div>
          {unreadCount > 0 && (
            <span aria-label={`${unreadCount} unread notifications`} className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold">
              {unreadCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setUnreadOnly(v => !v)}
            aria-pressed={unreadOnly}
            className={`rounded-xl border px-3 py-2 text-[13px] font-medium transition-colors ${unreadOnly ? "border-blue-400 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}
          >
            {unreadOnly ? "Showing unread" : "Show unread only"}
          </button>
          <button
            onClick={handleMarkAll}
            disabled={markAll.isPending || unreadCount === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-[13px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition-all"
          >
            <CheckCheck size={14} /> Mark all read
          </button>
        </div>
      </div>

      <DataTable
        columns={columns}
        data={notifications}
        rowKey={(row: AppNotification) => row.id}
        loading={isLoading || isFetching}
        loadingText="Loading notifications…"
        emptyTitle="No notifications"
        emptyDescription={unreadOnly ? "No unread notifications." : "You're all caught up."}
        initialPageSize={20}
        pageSizeOptions={[20, 50, 100]}
      />
    </div>
  );
}

export default NotificationsPage;
