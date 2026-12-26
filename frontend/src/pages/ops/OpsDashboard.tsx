import React from "react";
import { UserCheck, FileClock } from "lucide-react";
import DashShell from "../../components/DashShell";
import RotaHomePanel from "../../components/rota/RotaHomePanel";

const OpsDashboard: React.FC = () => (
  <DashShell role="Operations Manager" colorClass="bg-orange-600" stats={[
    { icon: UserCheck, label: "Active Clinicians", value: "89", sub: "On contract" },
    { icon: FileClock, label: "Renewals Due",      value: "5",  sub: "Next 30 days" },
  ]}>
    <RotaHomePanel />
  </DashShell>
);
export default OpsDashboard;
