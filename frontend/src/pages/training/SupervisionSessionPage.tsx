/**
 * SupervisionSessionPage.tsx: one session with its form, original document, reflection and competencies (TRN 03, TRN 04,
 * TRN 05). These can hold clinical cases, so only the roles that may read them get here, and each opening is logged (TRN 12).
 */
import { useState } from "react";
import { ArrowLeft, CalendarCheck } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import SessionContent from "../../components/clinician/SessionContent";
import ClinicianCompetencies from "../../components/training/ClinicianCompetencies";
import SessionChoiceModal, { type SessionChoice } from "../../components/training/SessionChoiceModal";
import SessionForm from "../../components/training/SessionForm";
import { cardCls, Flag, PageHead, Problem, Rag } from "../../components/training/parts";
import { LoadingFallback } from "../../components/ui/Spinner";
import { calendarContradicts, calendarNote, sessionStatusLabel, sessionTitle, sessionTypeLabel, supervisionTab, trainingAccess } from "../../config/training";
import { useAuth } from "../../context/AuthContext";
import { useSupervisionSession } from "../../hooks/useClinicianSupervision";
import { Btn } from "../super-admin/Clinician-Management/panels/shared";

export default function SupervisionSessionPage() {
  const { clinicianId = "", sessionId = "" } = useParams();
  const { user } = useAuth();
  const access = trainingAccess(user?.role);
  const { data: session, error } = useSupervisionSession(clinicianId, sessionId);
  const [choice, setChoice] = useState<SessionChoice | null>(null);

  if (error) return <Problem error={error} />;
  if (!session) return <LoadingFallback text="Loading the session…" />;
  return (
    <div className="space-y-5">
      <Link to={supervisionTab(clinicianId)} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-blue-700 hover:underline"><ArrowLeft size={14} aria-hidden /> All sessions of {session.clinicianName}</Link>
      <PageHead icon={CalendarCheck} title={`${session.clinicianName}, ${sessionTitle(session)}`}
        intro={[sessionTypeLabel(session.type), sessionStatusLabel(session.status), session.supervisorName && `Supervisor: ${session.supervisorName}`].filter(Boolean).join(" · ")}>
        <div className="flex flex-wrap items-center gap-2">
          <Rag status={session.ragStatus} autoConfirmed={session.autoConfirmed} />
          {access.manage && session.type && <Btn size="sm" variant="ghost" onClick={() => setChoice({ kind: "status", session })}>Mark as</Btn>}
          {access.changeRag && <Btn size="sm" variant="ghost" onClick={() => setChoice({ kind: "rag", session })}>Change RAG</Btn>}
        </div>
      </PageHead>
      {(session.calendarFailed || calendarContradicts(session)) && <Flag>{calendarNote(session)}</Flag>}
      {session.statusReason && <p className="text-sm text-slate-700">Reason: {session.statusReason}</p>}
      <section aria-label="Notes and documents" className={cardCls}><SessionContent session={session} manage={access.manage} archive={access.remove} /></section>
      {session.type === "monthly" && !session.emptyMonth && <SessionForm session={session} clinicianId={clinicianId} manage={access.manage} />}
      <ClinicianCompetencies clinicianId={clinicianId} manage={access.manage} session={["missed", "cancelled"].includes(session.status) ? undefined : session} />
      {choice && <SessionChoiceModal clinicianId={clinicianId} {...choice} onClose={() => setChoice(null)} />}
    </div>
  );
}
