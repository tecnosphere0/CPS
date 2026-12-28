/**
 * integrations/microsoft/microsoft.config.ts: the settings of the calendar sync (TRN 02). Read when they are needed, so
 * a setting that is missing stops nothing but the sync.
 *
 * PENDING CPS IT (section 10 pt24): the app registration with admin consent, and the list of mailboxes. Until then the
 * sync is off: nobody's calendar is read, and every screen says so.
 */

/** off: not connected. mock: made-up calendars from a JSON file (MICROSOFT_CALENDAR_MOCK_FILE), never in production. graph: Microsoft Graph. */
export type CalendarDriver = "off" | "mock" | "graph";

export function calendarDriver(): CalendarDriver {
  const driver = String(process.env.MICROSOFT_CALENDAR_DRIVER || "off").trim().toLowerCase();
  return driver === "mock" || driver === "graph" ? driver : "off";
}

/** The calendars CPS allows us to read, by email address. Nobody else's is ever asked for. */
export const calendarMailboxes = (): string[] =>
  [...new Set(String(process.env.MICROSOFT_CALENDAR_MAILBOXES || "").split(",").map((m) => m.trim().toLowerCase()).filter(Boolean))];

export const graphCredentials = () => ({
  tenantId: process.env.MICROSOFT_TENANT_ID || "",
  clientId: process.env.MICROSOFT_CLIENT_ID || "",
  clientSecret: process.env.MICROSOFT_CLIENT_SECRET || "",
});

/** The days that are read, before and after today. PROVISIONAL: the documents do not say it. */
export const CALENDAR_DAYS = { back: 7, ahead: 60 };

/** How many calendars are read at the same time. Microsoft limits an app to a few requests at once for each mailbox. */
export const CALENDARS_AT_A_TIME = 4;
