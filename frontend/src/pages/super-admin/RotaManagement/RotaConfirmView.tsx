import React, { useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Circle, Send } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../../../context/AuthContext";
import { useConfirm } from "../../../contexts/ConfirmContext";
import { canConfirmRota, canSendRota, canSetSendDate } from "../../../config/rotaRoleVisibility";
import { MonthClient, MonthStatus, useConfirmClientShifts, useConfirmRota, useMonthStatus, useRotaSettings, useSaveRotaSettings } from "../../../hooks/useRota";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { NativeSelect } from "../../../components/ui/select";
import SendRotaModal from "./SendRotaModal";
import { formatMoment, formatMonth, ukToday } from "./rotaDates";
import { ConfirmSide, MonthState, confirmSides, confirmationOf, describeNotConfirmed, monthState, plural, sendDateText, serverMessage } from "./rotaMessages";
import { FOCUS_RING, RotaEmpty, RotaError, RotaLoading } from "./rotaStates";

const STATE_BADGE: Record<MonthState, string> = {
  "Not confirmed": "border-slate-300 bg-slate-100 text-slate-800",
  "Waiting for the other confirmation": "border-amber-300 bg-amber-100 text-amber-900",
  Confirmed: "border-blue-300 bg-blue-100 text-blue-900",
  "Changed after it was confirmed": "border-amber-300 bg-amber-100 text-amber-900",
  Sent: "border-emerald-300 bg-emerald-100 text-emerald-900",
  "Sent, changed since": "border-red-300 bg-red-100 text-red-900",
  "Sent, not known if changed since": "border-slate-300 bg-slate-100 text-slate-800",
};

const SIDE_LABELS: Record<ConfirmSide, string> = { workforce: "Workforce VA", ops: "Ops manager" };

/* ── The day the rota is sent on ─────────────────────────────────────── */

function SendDayForm({ sendDay }: { sendDay: number | null }) {
  const [day, setDay] = useState(sendDay === null ? "" : String(sendDay));
  const save = useSaveRotaSettings({
    onSuccess: (reply: any) => toast.success(reply?.message || "Send day saved"),
    onError: (err: unknown) => toast.error(serverMessage(err)),
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(day ? Number(day) : null); }} className="mt-3 flex flex-wrap items-end gap-3 border-t border-slate-200 pt-3">
      <div className="w-40">
        <label htmlFor="rota-send-day" className="mb-1 block text-sm font-semibold text-slate-700">Send day</label>
        <NativeSelect id="rota-send-day" aria-describedby="rota-send-day-help" value={day} onChange={(e) => setDay(e.target.value)} className="h-11 bg-white py-2 focus-visible:ring-blue-600">
          <option value="">None</option>
          {Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
        </NativeSelect>
      </div>
      <Button type="submit" className="h-11" isLoading={save.isPending}>Save</Button>
      <p id="rota-send-day-help" className="w-full text-sm text-slate-600">On this day of each month the rota of the next month is sent to every client that both people have confirmed.</p>
    </form>
  );
}

function SendDate({ status }: { status: MonthStatus }) {
  const canSet = canSetSendDate(useAuth().user?.role);
  const settings = useRotaSettings({ enabled: canSet });
  return (
    <section aria-label="Send date" className="rounded-2xl border border-slate-200 bg-white p-4">
      <p className="text-sm text-slate-800">
        {sendDateText(status, formatMonth(status.month, status.year), ukToday())}
      </p>
      {canSet && settings.isError && (
        <p role="alert" className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-3 text-sm text-red-800">
          {serverMessage(settings.error)} <Button variant="outline" className="h-10" onClick={() => settings.refetch()}>Try again</Button>
        </p>
      )}
      {settings.data && <SendDayForm key={String(settings.data.send_day)} sendDay={settings.data.send_day} />}
    </section>
  );
}

/* ── One client ──────────────────────────────────────────────────────── */

function SendHistory({ client }: { client: MonthClient }) {
  if (!client.sends.length) return <p className="text-sm text-slate-600">Not sent yet.</p>;
  return (
    <details>
      <summary className={`flex min-h-10 w-fit cursor-pointer items-center rounded-lg text-sm font-semibold text-blue-700 ${FOCUS_RING}`}>
        Send history ({client.sends.length})
      </summary>
      <ol className="space-y-2 border-l-2 border-slate-200 pl-3">
        {client.sends.map((send) => (
          <li key={send.id} className="text-sm text-slate-800">
            <span className="font-semibold">{formatMoment(send.sent_at)}</span>, {send.sent_by_type === "job" ? "Automatic" : `by ${send.sent_by_name || "a former user"}`}
            {send.is_update && <Badge variant="outline" className="ml-2 border-slate-400 text-slate-800">Updated</Badge>}
            {send.delivery_status === "pending" && <span className="block text-slate-700">Being sent at this moment</span>}
            {send.delivery_status === "unconfirmed" && <span className="block font-semibold text-amber-900">It is not known whether the client received it. Ask them before you send it again</span>}
            {send.recipient_emails && <span className="block break-words text-slate-600">To {plural(send.recipient_emails.length, "contact")}: {send.recipient_emails.join(", ")}</span>}
          </li>
        ))}
      </ol>
    </details>
  );
}

interface ClientCardProps {
  client: MonthClient;
  sides: ConfirmSide[];
  canSend: boolean;
  /** The side that is being saved for this client. */
  saving: ConfirmSide | null;
  disabled: boolean;
  /** The provisional shifts of this client are being confirmed. */
  confirmingShifts: boolean;
  /** Why shifts stayed provisional the last time. */
  notConfirmed: string[];
  onConfirmShifts: () => void;
  onConfirm: (side: ConfirmSide) => void;
  onSend: () => void;
}

function ClientCard({ client, sides, canSend, saving, disabled, confirmingShifts, notConfirmed, onConfirmShifts, onConfirm, onSend }: ClientCardProps) {
  const state = monthState(client);
  const canConfirmShifts = client.can_edit && sides.length > 0 && client.provisional_shifts > 0;
  const open = client.can_edit ? sides.filter((side) => { const { at, changed } = confirmationOf(client, side); return !at || changed; }) : [];
  return (
    <li className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words text-base font-bold text-slate-900">{client.client_name}</h3>
          <p className="text-sm text-slate-600">{client.client_type}, ops manager: {client.responsible_ops_manager_name}</p>
        </div>
        <span className={`rounded-full border px-3 py-1 text-xs font-bold ${STATE_BADGE[state]}`}>{state}</span>
      </div>

      <p className="text-sm text-slate-800">
        {plural(client.shifts, "shift")}{client.provisional_shifts > 0 ? `, of which ${client.provisional_shifts} provisional. The client is only sent confirmed shifts` : ", none provisional"}
      </p>
      {notConfirmed.length > 0 && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">These shifts could not be confirmed:</p>
          <ul className="mt-1 list-disc pl-5">{notConfirmed.map((line) => <li key={line} className="break-words">{line}</li>)}</ul>
        </div>
      )}

      <dl className="grid gap-3 sm:grid-cols-2">
        {(["workforce", "ops"] as const).map((side) => {
          const { at, by, changed } = confirmationOf(client, side);
          return (
            <div key={side} className="rounded-xl bg-slate-50 p-3">
              <dt className="text-xs font-bold text-slate-600">{SIDE_LABELS[side]}</dt>
              <dd className="mt-1 flex items-start gap-2 text-sm text-slate-900">
                {!at ? <Circle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-500" />
                  : changed ? <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-800" />
                  : <CheckCircle2 size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-700" />}
                {at ? `Confirmed by ${by || "a former user"} on ${formatMoment(at)}${changed ? ". The rota was changed after that, so it has to be confirmed again" : ""}` : "Not confirmed yet"}
              </dd>
            </div>
          );
        })}
      </dl>

      {!client.has_contacts && <p className="text-sm font-semibold text-amber-900">This client has no contact with an email address, so its rota cannot be sent.</p>}

      {(open.length > 0 || canSend || canConfirmShifts) && (
        <div className="flex flex-wrap gap-2">
          {canConfirmShifts && (
            <Button variant="outline" className="h-auto min-h-10" disabled={disabled} isLoading={confirmingShifts} aria-label={`Confirm ${plural(client.provisional_shifts, "provisional shift")}: ${client.client_name}`} onClick={onConfirmShifts}>
              {!confirmingShifts && <Check size={14} aria-hidden="true" />} Confirm {plural(client.provisional_shifts, "provisional shift")}
            </Button>
          )}
          {open.map((side) => (
            <Button key={side} className="h-auto min-h-10 sm:!min-h-10" disabled={disabled} isLoading={saving === side} aria-label={`Confirm${sides.length > 1 ? ` as ${SIDE_LABELS[side]}` : ""}: ${client.client_name}`} onClick={() => onConfirm(side)}>
              {saving !== side && <Check size={14} aria-hidden="true" />} Confirm{sides.length > 1 && ` as ${SIDE_LABELS[side]}`}
            </Button>
          ))}
          {canSend && (
            <Button variant="outline" className="h-10" aria-label={`${client.sends.length ? "Send again as updated" : "Send now"}: ${client.client_name}`} onClick={onSend}>
              <Send size={14} aria-hidden="true" /> {client.sends.length ? "Send again as updated" : "Send now"}
            </Button>
          )}
        </div>
      )}

      <SendHistory client={client} />
    </li>
  );
}

/* ── The month ───────────────────────────────────────────────────────── */

export default function RotaConfirmView({ month, year }: { month: number; year: number }) {
  const role = useAuth().user?.role;
  const ask = useConfirm();
  const { data, isLoading, isPlaceholderData, isError, error, refetch } = useMonthStatus(month, year);
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const confirmRota = useConfirmRota({
    onSuccess: (reply: any) => toast.success(reply?.message || "Confirmation saved"),
    onError: (err: unknown) => toast.error(serverMessage(err)),
  });
  const [saving, setSaving] = useState<{ clientId: string; side: ConfirmSide } | null>(null);

  const confirmShifts = useConfirmClientShifts({ onError: (err: unknown) => toast.error(serverMessage(err)) });
  const [notConfirmed, setNotConfirmed] = useState<{ key: string; lines: string[] } | null>(null);
  const keyOf = (client: MonthClient) => `${client.client_id}|${year}-${month}`;
  const confirmClientShifts = (client: MonthClient) => {
    setNotConfirmed(null);
    confirmShifts.mutate({ client_id: client.client_id, month, year }, {
      onSuccess: (reply) => {
        const lines = describeNotConfirmed(reply.data.not_confirmed);
        setNotConfirmed(lines.length ? { key: keyOf(client), lines } : null);
        toast[lines.length ? "warning" : "success"](reply.message || "Shifts confirmed");
      },
    });
  };

  const title = formatMonth(month, year);
  const sides = canConfirmRota(role) ? confirmSides(role) : [];
  const clientToSend = data?.clients.find((c) => c.client_id === sendingTo);

  const confirm = async (client: MonthClient, side: ConfirmSide) => {
    if (client.provisional_shifts > 0 && !(await ask({
      title: `Confirm the rota of ${client.client_name}?`,
      description: `${client.provisional_shifts} of the ${plural(client.shifts, "shift")} in ${title} ${client.provisional_shifts === 1 ? "is" : "are"} still provisional and will not be in what the client is sent.`,
      destructive: false,
    }))) return;
    setSaving({ clientId: client.client_id, side });
    confirmRota.mutate(
      { client_id: client.client_id, month, year, ...(sides.length > 1 && { by: side }) },
      { onSettled: () => setSaving(null) }
    );
  };

  // The month before stays in `data` while this one loads; confirming must never start from it.
  if (isLoading || isPlaceholderData) return <RotaLoading text={`Loading ${title}…`} />;
  if (isError || !data) return <RotaError error={error} onRetry={refetch} />;

  return (
    <section aria-labelledby="confirm-title" className="space-y-4">
      <div>
        <h2 id="confirm-title" className="text-lg font-bold text-slate-800">Confirm and send: {title}</h2>
        <p className="text-sm text-slate-600">The Workforce VA and the ops manager both confirm the rota of a client before it is sent.</p>
      </div>
      <SendDate status={data} />
      {data.clients.length === 0 ? <RotaEmpty title={`No client has shifts in ${title}`} /> : (
        <ul className="grid gap-4 xl:grid-cols-2">
          {data.clients.map((client) => (
            <ClientCard
              key={client.client_id}
              client={client}
              sides={sides}
              canSend={canSendRota(role) && client.can_edit && (client.is_confirmed || client.sends.length > 0) && client.has_contacts}
              saving={saving?.clientId === client.client_id ? saving.side : null}
              disabled={saving !== null || confirmShifts.isPending}
              confirmingShifts={confirmShifts.isPending && confirmShifts.variables?.client_id === client.client_id}
              notConfirmed={notConfirmed?.key === keyOf(client) ? notConfirmed.lines : []}
              onConfirmShifts={() => confirmClientShifts(client)}
              onConfirm={(side) => confirm(client, side)}
              onSend={() => setSendingTo(client.client_id)}
            />
          ))}
        </ul>
      )}
      {clientToSend && <SendRotaModal client={clientToSend} month={month} year={year} onClose={() => setSendingTo(null)} />}
    </section>
  );
}
