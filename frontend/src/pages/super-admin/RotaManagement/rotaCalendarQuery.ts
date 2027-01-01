import { useMemo } from "react";
import { useRotaList } from "../../../hooks/useRota";
import { CalendarShift, shiftsOnDays } from "./rotaCalendar";
import { monthDays, monthOf, weekDays } from "./rotaDates";

export type CalendarView = "monthly" | "weekly";

const shiftsOf = (reply: any): CalendarShift[] => reply?.data?.shifts ?? [];

/** The shifts of the month or week around `date`. A week can lie in two months, so both are loaded. */
export function useRotaCalendar(view: CalendarView, date: string) {
  const days = useMemo(() => (view === "weekly" ? weekDays(date) : monthDays(date)), [view, date]);
  const first = useRotaList(monthOf(days[0]));
  const last = useRotaList(monthOf(days[days.length - 1]));
  const queries = [first, last];
  const failed = queries.find((q) => q.isError);
  const shifts = useMemo(() => shiftsOnDays([shiftsOf(first.data), shiftsOf(last.data)], days), [first.data, last.data, days]);
  return {
    days,
    shifts,
    // The hook keeps the month before on screen while the next one loads: those shifts are not the ones asked for.
    isLoading: !failed && queries.some((q) => q.isLoading || q.isPlaceholderData),
    error: failed?.error ?? null,
    refetch: () => queries.filter((q) => q.isError).forEach((q) => q.refetch()),
  };
}
