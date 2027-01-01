/**
 * sidebarConfig.ts
 *
 * UPDATED (May 2026):
 *    Clinician Management simplified to single direct link
 *    All tabs removed from dropdown
 *    Applied across: super_admin, ops_manager, workforce, director
 *    All other paths and sections unchanged
 *    System Settings dropdown kept at bottom for all roles
 *    FIX: Clinician "My Timesheet" path corrected → /portal/clinician/my-timesheet
 *
 * UPDATED (Jul 2026):
 *    Xero Codes and HubSpot moved out of FINANCE (super_admin)
 *    New "Integrations" submenu added under SYSTEM SETTINGS (super_admin)
 *    containing Xero Codes and HubSpot
 */

import { TRAINING_PAGES } from "../config/training";

export interface SidebarItem {
  icon: string;
  label: string;
  path?: string;
  children?: Omit<SidebarItem, "children">[];
}

// ─── FINANCE DASHBOARD ACCESS ROLES (AUTH 08) ───────────────────────────────
// TODO: [CPS to confirm] Specification states only Director and Finance have access.
// Currently super_admin is also allowed until CPS explicitly confirms whether super_admin
// should have access or if it must be strictly restricted to director and finance only.
export const FINANCE_DASHBOARD_ROLES: string[] = [
  "director",
  "finance",
  "super_admin",
];

export interface SidebarSection {
  section: string;
  items: SidebarItem[];
}

export type SidebarConfigType = Record<string, SidebarSection[]>;

const TRAINING_ITEMS: [keyof typeof TRAINING_PAGES, string, string][] = [
  ["tracker",      "CalendarCheck", "Supervision Tracker"],
  ["missedLog",    "XCircle",       "Missed and Cancelled"],
  ["remote",       "Monitor",       "Remote Supervision"],
  ["competencies", "Award",         "Competency Framework"],
  ["cppe",         "GraduationCap", "CPPE Progress"],
  ["mhra",         "AlertOctagon",  "MHRA Alerts"],
  ["resources",    "FolderOpen",    "Resources"],
];
/** The screens of Module 07 that this role may open. */
const trainingSection = (role: string): SidebarSection => ({
  section: "TRAINING",
  items: TRAINING_ITEMS.filter(([page]) => TRAINING_PAGES[page].roles.includes(role)).map(([page, icon, label]) => ({ icon, label, path: TRAINING_PAGES[page].path })),
});

export const sidebarConfig: SidebarConfigType = {

  // ════════════════════════════════════════════════════════════════
  super_admin: [
    {
      section: "MAIN",
      items: [
        { icon: "LayoutDashboard", label: "Dashboard", path: "/dashboard/super-admin" },
      ],
    },
    {
      section: "CLIENT MANAGEMENT",
      items: [
        { icon: "GitBranch", label: "Hierarchy View", path: "/dashboard/super-admin/clients" },
        {
          icon: "Building2",
          label: "Client Hierarchy",
          children: [
            { icon: "Building2",   label: "ICBs",                 path: "/dashboard/super-admin/clients/icb"        },
            { icon: "Layers",      label: "Federations / INT",     path: "/dashboard/super-admin/clients/federation" },
            { icon: "Network",     label: "Clients",               path: "/dashboard/super-admin/clients/pcn"        },
            { icon: "Stethoscope", label: "Practices / Surgeries", path: "/dashboard/super-admin/clients/practice"   },
          ],
        },
        { icon: "FileText", label: "Compliance Documents", path: "/dashboard/super-admin/compliance/documents" },
        { icon: "Layers",   label: "Compliance Groups",    path: "/dashboard/super-admin/compliance/groups"    },
        { icon: "Upload",   label: "Compliance Bulk Upload", path: "/dashboard/super-admin/compliance/bulk-upload" },
        
      ],
    },
    {
      section: "OPERATIONS",
      items: [
        { icon: "UserCheck",     label: "Clinician Management", path: "/dashboard/clinicians" },
        { icon: "Calendar",      label: "Rota Management",      path: "/dashboard/rota"       },
        { icon: "FileSignature", label: "Contracts",            path: "/dashboard/contracts"  },
      ],
    },
    {
      section: "FINANCE",
      items: [
        { icon: "BarChart3",  label: "Finance Dashboard", path: "/dashboard/finance"    },
        {
  icon: "History",
  label: "Client History",
  path: "/dashboard/super-admin/rate-history",
},
        { icon: "Clock",      label: "Timesheets",         path: "/dashboard/timesheets" },
        { icon: "Receipt",    label: "Invoices",           path: "/dashboard/invoices"   },
        { icon: "TrendingUp", label: "Headcount",          path: "/dashboard/headcount"  },
        
      ],
    },
    trainingSection("super_admin"),
    {
      section: "HR & COMPLIANCE",
      items: [
        { icon: "ClipboardCheck", label: "Compliance",       path: "/dashboard/compliance" },
        { icon: "CalendarOff",    label: "Leave Management", path: "/dashboard/leave"      },
        { icon: "UserPlus",       label: "Onboarding",       path: "/dashboard/onboarding" },
        { icon: "Key",            label: "System Access",    path: "/dashboard/access"     },
        { icon: "AlertTriangle",  label: "Complaints",       path: "/dashboard/complaints" },
      ],
    },
    {
      section: "REPORTS",
      items: [
        { icon: "PieChart", label: "Reports",       path: "/dashboard/reports"       },
        { icon: "Bell",     label: "Notifications", path: "/dashboard/notifications" },
      ],
    },
    {
      section: "SYSTEM SETTINGS",
      items: [
        {
          icon: "Settings",
          label: "System Settings",
          children: [
            { icon: "Shield",     label: "Roles & Permissions", path: "/dashboard/super-admin/users" },
            { icon: "ScrollText", label: "Audit Trail",          path: "/dashboard/super-admin/audit" },
          ],
        },
        {
          icon: "Plug",
          label: "Integrations",
          children: [
            { icon: "Hash", label: "Xero Codes", path: "/dashboard/xero"    },
            { icon: "Link", label: "HubSpot",     path: "/dashboard/hubspot" },
          ],
        },
      ],
    },
  ],

  // ════════════════════════════════════════════════════════════════
  director: [
    {
      section: "MAIN",
      items: [
        { icon: "LayoutDashboard", label: "Dashboard", path: "/dashboard/director" },
      ],
    },
    {
      section: "CLIENT MANAGEMENT",
      items: [
        {
          icon: "Building2",
          label: "Client Hierarchy",
          children: [
            { icon: "Network",     label: "PCNs",                  path: "/dashboard/super-admin/clients/pcn"      },
            { icon: "Stethoscope", label: "Practices / Surgeries", path: "/dashboard/super-admin/clients/practice" },
          ],
        },
        { icon: "GitBranch", label: "Hierarchy View", path: "/dashboard/super-admin/clients" },
      ],
    },
    {
      section: "VIEW ONLY",
      items: [
        { icon: "BarChart3",     label: "Finance Dashboard",    path: "/dashboard/finance"       },
        { icon: "FileSignature", label: "Contracts",            path: "/dashboard/contracts"     },
        { icon: "AlertTriangle", label: "Complaints",           path: "/dashboard/complaints"    },
        { icon: "UserCheck",     label: "Clinician Management", path: "/dashboard/clinicians"    },
        { icon: "ClipboardCheck", label: "Compliance",          path: "/dashboard/compliance"    },
        { icon: "PieChart",      label: "Monthly Reports",      path: "/dashboard/reports"       },
        { icon: "Bell",          label: "Notifications",        path: "/dashboard/notifications" },
      ],
    },
    trainingSection("director"),
    {
      section: "SYSTEM SETTINGS",
      items: [
        {
          icon: "Settings",
          label: "System Settings",
          children: [
            { icon: "Shield",     label: "Roles & Permissions", path: "/dashboard/super-admin/users" },
            { icon: "ScrollText", label: "Audit Trail",          path: "/dashboard/super-admin/audit" },
          ],
        },
      ],
    },
  ],

  // ════════════════════════════════════════════════════════════════
  ops_manager: [
    {
      section: "MAIN",
      items: [
        { icon: "LayoutDashboard", label: "Dashboard", path: "/dashboard/ops-manager" },
      ],
    },
    {
      section: "CLIENT MANAGEMENT",
      items: [
        {
          icon: "Building2",
          label: "Client Hierarchy",
          children: [
            { icon: "Building2",   label: "ICBs",                 path: "/dashboard/super-admin/clients/icb"      },
            { icon: "Layers",      label: "Federations / INT",     path: "/dashboard/super-admin/clients"          },
            { icon: "Network",     label: "PCNs",                  path: "/dashboard/super-admin/clients/pcn"      },
            { icon: "Stethoscope", label: "Practices / Surgeries", path: "/dashboard/super-admin/clients/practice" },
          ],
        },
        { icon: "GitBranch", label: "Hierarchy View",    path: "/dashboard/super-admin/clients"           },
        { icon: "Layers",    label: "Compliance Groups", path: "/dashboard/super-admin/compliance/groups" },
      ],
    },
    {
      section: "WORKFORCE",
      items: [
        { icon: "UserCheck", label: "Clinician Management", path: "/dashboard/clinicians" },
        { icon: "Calendar",  label: "Rota Management",      path: "/dashboard/rota"       },
        { icon: "RefreshCw", label: "Cover & Gaps",         path: "/dashboard/cover"      },
      ],
    },
    {
      section: "CONTRACTS",
      items: [
        { icon: "FileSignature", label: "Active Contracts",     path: "/dashboard/contracts"    },
        { icon: "FileClock",     label: "Renewals",             path: "/dashboard/renewals"     },
        { icon: "GitBranch",     label: "Mid-Contract Changes", path: "/dashboard/mid-contract" },
      ],
    },
    {
      section: "ONBOARDING",
      items: [
        { icon: "UserPlus", label: "New Starter Handover", path: "/dashboard/onboarding"    },
        { icon: "Package",  label: "Welcome Packs",        path: "/dashboard/welcome-packs" },
        { icon: "Key",      label: "System Access",        path: "/dashboard/access"        },
      ],
    },
    trainingSection("ops_manager"),
    {
      section: "OTHER",
      items: [
        { icon: "AlertTriangle",  label: "Complaints",       path: "/dashboard/complaints"    },
        { icon: "ClipboardCheck", label: "Compliance",       path: "/dashboard/compliance"    },
        { icon: "CalendarOff",    label: "Leave Management", path: "/dashboard/leave"         },
        { icon: "PieChart",       label: "Monthly Reports",  path: "/dashboard/reports"       },
        { icon: "Bell",           label: "Notifications",    path: "/dashboard/notifications" },
      ],
    },
    {
      section: "SYSTEM SETTINGS",
      items: [
        {
          icon: "Settings",
          label: "System Settings",
          children: [
            { icon: "Shield",     label: "Roles & Permissions", path: "/dashboard/super-admin/users" },
            { icon: "ScrollText", label: "Audit Trail",          path: "/dashboard/super-admin/audit" },
          ],
        },
      ],
    },
  ],

  // ════════════════════════════════════════════════════════════════
  finance: [
    {
      section: "MAIN",
      items: [
        { icon: "LayoutDashboard", label: "Dashboard", path: "/dashboard/finance" },
      ],
    },
    {
      section: "TIMESHEETS",
      items: [
        { icon: "Clock",      label: "Approve Timesheets",    path: "/dashboard/timesheets"    },
        { icon: "GitCompare", label: "Variance Analysis",     path: "/dashboard/variance"      },
        { icon: "RefreshCw",  label: "Cover Hours",           path: "/dashboard/cover-hours"   },
        { icon: "Activity",   label: "Working Hour Patterns", path: "/dashboard/hour-patterns" },
      ],
    },
    {
      section: "INVOICES",
      items: [
        { icon: "Receipt",  label: "Contractor Invoices", path: "/dashboard/contractor-invoices" },
        { icon: "FileText", label: "Client Invoices",     path: "/dashboard/client-invoices"     },
      ],
    },
    {
      section: "CODES & REPORTS",
      items: [
        { icon: "Hash",       label: "Staff Xero Codes",   path: "/dashboard/staff-xero"    },
        { icon: "Hash",       label: "Client Xero Codes",  path: "/dashboard/client-xero"   },
        { icon: "Users",      label: "Headcount Analysis", path: "/dashboard/headcount"     },
        { icon: "DollarSign", label: "Expenses",           path: "/dashboard/expenses"      },
        { icon: "Bell",       label: "Notifications",      path: "/dashboard/notifications" },
      ],
    },
    {
      section: "SYSTEM SETTINGS",
      items: [
        {
          icon: "Settings",
          label: "System Settings",
          children: [
            { icon: "Shield",     label: "Roles & Permissions", path: "/dashboard/super-admin/users" },
            { icon: "ScrollText", label: "Audit Trail",          path: "/dashboard/super-admin/audit" },
          ],
        },
      ],
    },
  ],

  // ════════════════════════════════════════════════════════════════
  training_manager: [
    {
      section: "MAIN",
      items: [
        { icon: "LayoutDashboard", label: "Dashboard", path: "/dashboard/training" },
      ],
    },
    trainingSection("compliance_training"),
    {
      section: "CLINICIANS",
      items: [
        { icon: "Users",        label: "Clinician Directory", path: "/dashboard/clinicians"    },
        { icon: "BookMarked",   label: "Study Leave Log",     path: "/dashboard/study-leave"   },
        { icon: "Compass",      label: "Scope of Practice",   path: "/dashboard/scope"         },
        { icon: "CalendarOff",  label: "Absences (View)",     path: "/dashboard/absences"      },
        { icon: "Bell",         label: "Notifications",       path: "/dashboard/notifications" },
      ],
    },
    {
      section: "SYSTEM SETTINGS",
      items: [
        {
          icon: "Settings",
          label: "System Settings",
          children: [
            { icon: "Shield",     label: "Roles & Permissions", path: "/dashboard/super-admin/users" },
            { icon: "ScrollText", label: "Audit Trail",          path: "/dashboard/super-admin/audit" },
          ],
        },
      ],
    },
  ],

  // ════════════════════════════════════════════════════════════════
  workforce_manager: [
    {
      section: "MAIN",
      items: [
        { icon: "LayoutDashboard", label: "Dashboard", path: "/dashboard/workforce" },
      ],
    },
    {
      section: "CLINICIANS",
      items: [
        { icon: "UserCheck", label: "Clinician Management", path: "/dashboard/clinicians" },
        { icon: "Compass",   label: "Scope of Practice",   path: "/dashboard/scope"      },
        { icon: "Phone",     label: "Staff Contacts",      path: "/dashboard/contacts"   },
      ],
    },
    {
      section: "ROTA & COVER",
      items: [
        { icon: "Calendar",    label: "Monthly Rota",   path: "/dashboard/rota"      },
        { icon: "RefreshCw",   label: "Cover Requests", path: "/dashboard/cover"     },
        { icon: "AlertCircle", label: "Rota Gaps",      path: "/dashboard/rota-gaps" },
      ],
    },
    trainingSection("workforce"),
    {
      section: "HR & COMPLIANCE",
      items: [
        { icon: "Key",            label: "System Access",      path: "/dashboard/access"        },
        { icon: "ClipboardCheck", label: "Compliance",         path: "/dashboard/compliance"    },
        { icon: "CalendarOff",    label: "Leave Requests",     path: "/dashboard/leave"         },
        { icon: "UserPlus",       label: "Onboarding",         path: "/dashboard/onboarding"    },
        { icon: "Bell",           label: "Notifications",      path: "/dashboard/notifications" },
      ],
    },
    {
      section: "SYSTEM SETTINGS",
      items: [
        {
          icon: "Settings",
          label: "System Settings",
          children: [
            { icon: "Shield",     label: "Roles & Permissions", path: "/dashboard/super-admin/users" },
            { icon: "ScrollText", label: "Audit Trail",          path: "/dashboard/super-admin/audit" },
          ],
        },
      ],
    },
  ],

  // ════════════════════════════════════════════════════════════════
  clinician: [
    {
      section: "MAIN",
      items: [
        { icon: "Home", label: "Dashboard", path: "/portal/clinician" },
      ],
    },
    {
      section: "MY WORK",
      items: [
        { icon: "Clock",         label: "My Timesheet",     path: "/portal/clinician/my-timesheet" },
        { icon: "Timer",         label: "Log My Hours",    path: "/portal/clinician/enter-hours" },
        { icon: "CalendarClock", label: "My Availability",  path: "/portal/clinician/availability" },
        { icon: "CalendarOff",   label: "Apply for Leave",  path: "/portal/clinician/apply-leave"  },
      ],
    },
    {
      section: "MY TRAINING",
      items: [
        { icon: "CalendarCheck", label: "My Supervision",     path: "/portal/clinician/supervision"        },
        { icon: "Monitor",       label: "Remote Supervision", path: "/portal/clinician/remote-supervision" },
        { icon: "AlertOctagon",  label: "MHRA Alerts",        path: "/portal/clinician/mhra"               },
        { icon: "Award",         label: "My Competencies",    path: "/portal/clinician/competencies"       },
        { icon: "GraduationCap", label: "My CPPE Progress",   path: "/portal/clinician/cppe"               },
      ],
    },
    {
      section: "MY COMPLIANCE",
      items: [
        { icon: "ShieldCheck",    label: "My Compliance",       path: "/portal/clinician/compliance"    },
        { icon: "ClipboardCheck", label: "Mandatory Training",  path: "/portal/clinician/mandatory"     },
        { icon: "Upload",         label: "Upload Certificates", path: "/portal/clinician/certificates"  },
        { icon: "FolderOpen",     label: "Resources",           path: "/portal/clinician/resources"     },
        { icon: "Bell",           label: "My Notifications",    path: "/portal/clinician/notifications" },
      ],
    },
    {
      section: "SYSTEM SETTINGS",
      items: [
        {
          icon: "Settings",
          label: "System Settings",
          children: [
            { icon: "User",       label: "My Profile",          path: "/portal/clinician/profile"    },
            { icon: "Shield",     label: "Roles & Permissions", path: "/dashboard/super-admin/users" },
            { icon: "ScrollText", label: "Audit Trail",          path: "/dashboard/super-admin/audit" },
          ],
        },
      ],
    },
  ],
};

// Map canonical database roles to their respective sidebar navigation sections
sidebarConfig.training = sidebarConfig.training_manager;
// Compliance & Training edits the document catalogue (Module 06, section 4).
sidebarConfig.compliance_training = [
  ...sidebarConfig.training_manager,
  {
    section: "COMPLIANCE",
    items: [
      { icon: "ClipboardCheck", label: "Compliance", path: "/dashboard/compliance" },
      { icon: "FileText", label: "Compliance Documents", path: "/dashboard/super-admin/compliance/documents" },
      { icon: "Layers",   label: "Compliance Groups",    path: "/dashboard/super-admin/compliance/groups"    },
      { icon: "Upload",   label: "Compliance Bulk Upload", path: "/dashboard/super-admin/compliance/bulk-upload" },
    ],
  },
];
sidebarConfig.workforce = sidebarConfig.workforce_manager;
