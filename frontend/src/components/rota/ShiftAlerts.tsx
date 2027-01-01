import React, { useRef, useState } from "react";
import { CalendarClock, CalendarPlus, CalendarX, Check, CheckCheck, LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../ui/Button";
import { useMarkNotificationRead, useNotifications } from "../../hooks/useNotifications";
import { notificationLabel, shiftAlerts, ukDateTime } from "./rotaHome";

const KIND_STYLE: Record<string, { icon: LucideIcon; cls: string }> = {
  shift_booked:    { icon: CalendarPlus,  cls: "bg-green-50 text-green-800" },
  shift_changed:   { icon: CalendarClock, cls: "bg-blue-50 text-blue-800" },
  shift_cancelled: { icon: CalendarX,     cls: "bg-red-50 text-red-800" },
};

/** ROT 12: a new, changed or cancelled shift, on the clinician's home page until it is marked as read. */
export default function ShiftAlerts() {
  // The highest limit of the API, so that other notifications do not push a shift alert off the list.
  const { data, isError, isFetching, refetch } = useNotifications({ unread: true, limit: 200 });
  const markRead = useMarkNotificationRead();
  const [marking, setMarking] = useState<string[]>([]);
  const title = useRef<HTMLHeadingElement>(null);

  const alerts = shiftAlerts(data?.notifications);

  const markAsRead = async (ids: string[]) => {
    setMarking(ids);
    const results = await Promise.allSettled(ids.map((id) => markRead.mutateAsync(id)));
    setMarking([]);

    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) toast.error(failed.reason?.response?.data?.message || "Could not mark as read. Try again.");
    else toast.success(ids.length === 1 ? "Marked as read" : "All marked as read");
    // The button that had the focus is gone with its row.
    title.current?.focus();
  };

  if (isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800">
        Changes to your shifts could not be loaded.
        <Button variant="outline" className="sm:min-h-10" isLoading={isFetching} onClick={() => refetch()}>Try again</Button>
      </div>
    );
  }

  if (alerts.length === 0) return null;

  return (
    <section aria-labelledby="shift-alerts-title" className="overflow-hidden rounded-2xl border border-blue-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-6">
        <h2 id="shift-alerts-title" ref={title} tabIndex={-1} className="rounded text-base font-bold text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
          Changes to your shifts ({alerts.length})
        </h2>
        {alerts.length > 1 && (
          <Button
            variant="outline" className="sm:min-h-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            disabled={marking.length > 0} onClick={() => markAsRead(alerts.map((n) => n.id))}
          >
            <CheckCheck size={15} aria-hidden="true" /> Mark all as read
          </Button>
        )}
      </div>

      <ul className="divide-y divide-slate-100">
        {alerts.map((alert) => {
          const { icon: Icon, cls } = KIND_STYLE[alert.type];
          return (
            <li key={alert.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-6">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${cls}`}>
                  <Icon size={17} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900">{notificationLabel(alert.type)}</p>
                  {alert.message && <p className="break-words text-sm text-slate-700">{alert.message}</p>}
                  <p className="mt-0.5 text-xs text-slate-600">{ukDateTime(alert.createdAt)}</p>
                </div>
              </div>
              <Button
                variant="ghost" className="ml-8 self-start sm:ml-0 sm:min-h-10 sm:self-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                aria-label={`Mark as read: ${notificationLabel(alert.type)}. ${alert.message || ""}`}
                disabled={marking.length > 0} onClick={() => markAsRead([alert.id])}
              >
                <Check size={15} aria-hidden="true" /> Mark as read
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
