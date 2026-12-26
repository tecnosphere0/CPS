import React, { useState } from "react";
import { Send } from "lucide-react";
import { toast } from "sonner";
import { MonthClient, useSendRotaToClient } from "../../../hooks/useRota";
import { Button } from "../../../components/ui/Button";
import { Dialog, DialogCloseButton, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { formatMonth } from "./rotaDates";
import { describeSendReply, plural } from "./rotaMessages";
import { FormError, useReturnFocus } from "./rotaStates";

export interface SendRotaModalProps {
  client: MonthClient;
  month: number;
  year: number;
  onClose: () => void;
}

export default function SendRotaModal({ client, month, year, onClose }: SendRotaModalProps) {
  const emails = [...new Set(client.contact_emails ?? [])];
  const [ticked, setTicked] = useState(emails);
  const returnFocus = useReturnFocus();
  const send = useSendRotaToClient();
  // What the user opened this for: a refresh of the page does not turn a first send into a second one.
  const [isUpdate] = useState(client.sends.length > 0);

  const toggle = (email: string) => setTicked((now) => (now.includes(email) ? now.filter((e) => e !== email) : [...now, email]));
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    send.mutate({ clientId: client.client_id, data: { month, year, recipients: ticked, resend: isUpdate } }, {
      onSuccess: (reply: any) => {
        const { isWarning, text } = describeSendReply(reply, client.client_name);
        if (isWarning) toast.warning(text, { duration: 15_000 });
        else toast.success(text);
        onClose();
      },
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="gap-0 bg-white" {...returnFocus}>
        <DialogHeader className="pr-12">
          <DialogTitle className="leading-snug">{isUpdate ? "Send the rota again as updated" : "Send the rota"}</DialogTitle>
          <DialogDescription className="text-slate-600">
            {client.client_name}, {formatMonth(month, year)}. {client.shifts === 0 ? "The email says that no shifts are booked in this month any more." : "The email has a PDF with the names, dates and times."}
          </DialogDescription>
        </DialogHeader>
        <DialogCloseButton className="p-3 opacity-100" />
        <form onSubmit={submit}>
          <div className="space-y-3 px-4 py-4 sm:px-6">
            <fieldset>
              <legend className="mb-1 text-sm font-semibold text-slate-700">Send to</legend>
              {emails.map((email) => (
                <label key={email} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-900">
                  <input type="checkbox" checked={ticked.includes(email)} onChange={() => toggle(email)} className="h-5 w-5 shrink-0 accent-blue-600" />
                  <span className="min-w-0 break-all">{email}</span>
                </label>
              ))}
            </fieldset>
            <p role="status" className="text-sm text-slate-600">
              {ticked.length ? `${plural(ticked.length, "contact")} chosen.` : "Choose at least one contact."}
            </p>
            {send.error && <FormError error={send.error} />}
          </div>
          <DialogFooter>
            <Button variant="outline" className="h-10" onClick={onClose}>Close</Button>
            <Button type="submit" className="h-10" disabled={!ticked.length} isLoading={send.isPending}>
              {!send.isPending && <Send size={14} aria-hidden="true" />} {isUpdate ? "Send as updated" : "Send rota"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
