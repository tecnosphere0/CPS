import React from "react";
import ClinicianSupervisionPage from "./ClinicianSupervisionPage";
import { REFLECTION_TYPES } from "../../config/training";

/** The sessions that ask for a reflection. */
export default function RemoteSupervisionPage() {
  return <ClinicianSupervisionPage title="Remote Supervision" types={REFLECTION_TYPES} />;
}
