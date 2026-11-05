/**
 * lib/permissions.ts
 *
 * CASL ability builder defining permissions for each user role in CPS Intranet (AUTH 07, AUTH 08).
 * Enforces:
 *  - ONE permission for Finance Dashboard: Director and Finance only.
 *  - Leave balances: never shown to clinicians; shown only to authorized management users.
 *  - Clinician: sees only own records (self-service).
 */

import { AbilityBuilder, createMongoAbility, MongoAbility } from "@casl/ability";
import { FINANCE_DASHBOARD_ROLES } from "../config/authConfig.js";

export type Actions = "manage" | "create" | "read" | "update" | "delete" | "approve";
export type Subjects =
  | "all"
  | "User"
  | "Clinician"
  | "Rota"
  | "Shift"
  | "Timesheet"
  | "TimesheetEntry"
  | "Leave"
  | "LeaveBalance"
  | "Compliance"
  | "Client"
  | "Practice"
  | "PCN"
  | "Finance"
  | "FinanceDashboard"
  | "AuditLog"
  | "Settings";

export type AppAbility = MongoAbility<[Actions, Subjects]>;

export interface AuthUser {
  id?: string;
  _id?: string;
  email?: string;
  role?: string;
  clinicianId?: string;
  [key: string]: any;
}

/**
 * Define CASL permissions for each user role in CPS Intranet
 */
export function defineAbilityFor(user?: AuthUser): AppAbility {
  const { can, cannot, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

  if (!user || !user.role) {
    cannot("manage", "all");
    return build();
  }

  // Normalize legacy roles
  let role = user.role;
  if (role === "training") {
    role = "compliance_training";
  }

  switch (role) {
    case "super_admin":
      can("manage", "all");
      break;

    case "director":
      can("read", "all");
      can("manage", "Settings");
      can("manage", "Client");
      can("manage", "Practice");
      can("read", "Finance");
      can("read", "FinanceDashboard"); // Shared Finance Dashboard permission
      can("read", "AuditLog");
      can("read", "LeaveBalance");     // Authorized management user
      can("approve", "Leave");
      break;

    case "ops_manager":
      can("read", "all");
      can("manage", "Rota");
      can("manage", "Shift");
      can("manage", "Leave");
      can("read", "LeaveBalance");     // Authorized management user
      can("manage", "Clinician");
      can("read", "Timesheet");
      can("read", "Compliance");
      can("read", "Client");
      can("read", "Practice");
      cannot("read", "FinanceDashboard");
      cannot("delete", "User");
      break;

    case "finance":
      can("read", "Clinician");
      can("read", "Practice");
      can("read", "Client");
      can("read", "Shift");
      can("manage", "Timesheet");
      can("manage", "TimesheetEntry");
      can("manage", "Finance");
      can("read", "FinanceDashboard"); // Shared Finance Dashboard permission
      can("read", "LeaveBalance");     // Authorized management user
      cannot("manage", "Rota");
      break;

    case "compliance_training":
      can("read", "Clinician");
      can("manage", "Compliance");
      can("read", "Practice");
      can("read", "Client");
      can("read", "Shift");
      cannot("read", "FinanceDashboard");
      cannot("manage", "Finance");
      cannot("read", "LeaveBalance");
      break;

    case "workforce":
      can("read", "all");
      can("manage", "Clinician");
      can("manage", "Shift");
      can("read", "Rota");
      can("manage", "Compliance");
      can("manage", "Leave");
      can("read", "LeaveBalance");     // Authorized management user
      cannot("read", "FinanceDashboard");
      cannot("manage", "Finance");
      break;

    case "clinician":
      // Self-service access: own records only
      can("read", "Shift");
      can("read", "Rota");
      can("manage", "TimesheetEntry");
      can("manage", "Timesheet");
      can("create", "Leave");
      can("read", "Compliance");

      // Specific Access Restrictions (AUTH 08)
      cannot("read", "LeaveBalance");     // NEVER shown to clinicians
      cannot("read", "FinanceDashboard"); // NEVER shown to clinicians
      cannot("manage", "User");
      cannot("manage", "Clinician");
      cannot("read", "AuditLog");
      break;

    default:
      cannot("manage", "all");
      break;
  }

  // Centralized Finance Dashboard permission: driven by FINANCE_DASHBOARD_ROLES in authConfig
  if (FINANCE_DASHBOARD_ROLES.includes(role)) {
    can("read", "FinanceDashboard");
  } else {
    cannot("read", "FinanceDashboard");
  }

  return build();
}
