import { canViewGaps } from "../../../config/rotaRoleVisibility";

const TABS = [
  { key: "monthly", label: "Monthly" },
  { key: "weekly", label: "Weekly" },
  { key: "gaps", label: "Gaps" },
  { key: "cover", label: "Cover" },
  { key: "dashboard", label: "Cover figures" },
  { key: "confirm", label: "Confirm and send" },
  { key: "diary", label: "Clinician diary" },
] as const;

export type RotaTab = (typeof TABS)[number]["key"];

const GAP_TABS: RotaTab[] = ["gaps", "cover", "dashboard"];

export const rotaTabs = (role?: string) => TABS.filter(({ key }) => canViewGaps(role) || !GAP_TABS.includes(key));

/** The tab of the URL, or the monthly rota when it is unknown or not for this role. */
export const openTab = (wanted: string | null, role?: string): RotaTab =>
  rotaTabs(role).find(({ key }) => key === wanted)?.key ?? "monthly";
