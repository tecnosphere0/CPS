import React from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarCheck, GraduationCap, ClipboardCheck, AlertTriangle } from "lucide-react";
import DashShell from "../../components/DashShell";
import { clinicianService } from "../../services/api";

/** The first and the last day of this month in the UK. */
export function thisMonth(now = new Date()): { from: string; to: string } {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const [year, month] = today.split("-").map(Number);
  return { from: `${today.slice(0, 7)}-01`, to: `${today.slice(0, 7)}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}` };
}

/** What the card says while there is no figure; a figure is never made up. */
const shown = <T,>({ data, isError }: { data?: T; isError: boolean }, card: (data: T) => { value: string; sub: string }) =>
  data !== undefined ? card(data) : isError ? { value: "–", sub: "Not available" } : { value: "…", sub: "Loading" };

const TrainingDashboard: React.FC = () => {
  const booked  = useQuery({ queryKey: ["training", "dashboard", "booked"], queryFn: () => clinicianService.countSupervisions({ status: "booked", ...thisMonth() }) });
  const overdue = useQuery({ queryKey: ["training", "dashboard", "overdue-reflections"], queryFn: () => clinicianService.countSupervisions({ reflection: "overdue" }) });
  const alerts  = useQuery({ queryKey: ["training", "dashboard", "mhra"], queryFn: () => clinicianService.getMhraAlerts().then((r) => r.data.alerts as any[]) });
  const cppe    = useQuery({ queryKey: ["training", "dashboard", "cppe"], queryFn: () => clinicianService.getCppeSummary().then((r) => r.data.summary) });

  return (
    <DashShell role="Training & Development" colorClass="bg-green-600" stats={[
      { icon: CalendarCheck,  label: "Supervisions Booked", ...shown(booked, (n) => ({ value: String(n), sub: "This month" })) },
      { icon: ClipboardCheck, label: "Overdue Reflections", ...shown(overdue, (n) => ({ value: String(n), sub: "Past the 7-day deadline" })) },
      { icon: AlertTriangle,  label: "MHRA Not Acknowledged", ...shown(alerts, ([latest]) => (latest
        ? { value: String(latest.sentTo - latest.acknowledged), sub: `Latest alert, sent to ${latest.sentTo}` } : { value: "0", sub: "No alerts yet" })) },
      // The days used come from Module 08. Until then nobody can be called behind or on track.
      { icon: GraduationCap,  label: "CPPE Behind", ...shown(cppe, (s) => ({
        value: s.behind || !s.notKnown ? String(s.behind) : "Not known",
        sub: `${s.enrolled} enrolled${s.behind && s.notKnown ? `, ${s.notKnown} not known` : ""}` })) },
    ]} />
  );
};
export default TrainingDashboard;
