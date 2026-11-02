import React from "react";
import { Navigate } from "react-router-dom";

/**
 * Decommissioned in accordance with CPS Module 01 Security Specification:
 * "Clinicians must NEVER see leave balances."
 * All attempts to access this page redirect immediately to the clinician portal.
 */
export default function MyLeaveBalancePage() {
  return <Navigate to="/portal/clinician/apply-leave" replace />;
}
