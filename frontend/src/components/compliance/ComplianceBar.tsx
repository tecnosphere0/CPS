interface Props { percentage: number; label: string; className?: string }

/** The compliance percentage as a bar, with the number next to it. */
export const ComplianceBar = ({ percentage, label, className = "" }: Props) => {
  const colour = percentage === 100 ? "bg-green-600" : percentage >= 50 ? "bg-amber-500" : "bg-red-600";
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <div role="progressbar" aria-label={label} aria-valuenow={percentage} aria-valuemin={0} aria-valuemax={100}
        className="h-2 min-w-12 flex-1 overflow-hidden rounded-full bg-slate-200">
        <div className={`h-full rounded-full ${colour}`} style={{ width: `${percentage}%` }} />
      </div>
      <span className="w-10 shrink-0 text-right text-sm font-bold tabular-nums text-slate-700">{percentage}%</span>
    </div>
  );
};
