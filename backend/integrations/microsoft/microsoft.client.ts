/**
 * integrations/microsoft/microsoft.client.ts: reads one calendar from Microsoft Graph, Outlook and Teams alike (a Teams
 * meeting is in the same calendar). It only reads: there is no call here that changes anything.
 *
 * The application permission it needs is Calendars.ReadBasic.All, which leaves out the text of a meeting; CPS IT can
 * limit it to the mailboxes on the list. No subject is asked for.
 *
 * NOT TESTED against Microsoft: there is no app registration yet (section 10 pt24). The tests run it against a local
 * server that answers as the Graph documentation describes. It uses axios, which the backend already has, for the one
 * token request and the one read; @azure/msal-node would be the alternative.
 */
import fs from "fs";
import axios, { AxiosInstance, AxiosResponse } from "axios";
import { calendarDriver, graphCredentials } from "./microsoft.config.js";

export interface CalendarMeeting {
  /** Of this occurrence: each one in a recurring series has its own. */
  eventId: string;
  seriesId: string | null;
  startsAt: string; // ISO, UTC
  endsAt: string;
  cancelled: boolean;
  /** The email addresses of everyone in it, the organiser too, in lower case. No rooms. */
  people: string[];
}
export interface CalendarClient {
  /** The meetings between two moments, each occurrence of a series apart. Throws CalendarError. */
  meetings(mailbox: string, from: string, to: string): Promise<CalendarMeeting[]>;
}

/** Why a calendar could not be read, in words that can be shown. */
export class CalendarError extends Error {}

const ATTEMPTS = 4;
const LONGEST_WAIT_MS = 30_000;
const MOST_PAGES = 20;
/** A limit was reached, or Microsoft has a problem: worth another try. */
const TRY_AGAIN = [429, 500, 502, 503, 504];

interface Options { loginUrl?: string; graphUrl?: string; wait?: (ms: number) => Promise<unknown> }

export class GraphCalendarClient implements CalendarClient {
  private readonly http: AxiosInstance = axios.create({ timeout: 15_000, validateStatus: () => true, maxRedirects: 0 });
  private readonly loginUrl: string;
  private readonly graphUrl: string;
  private readonly wait: (ms: number) => Promise<unknown>;
  private token: { value: string; until: number } | null = null;

  constructor(private readonly credentials: ReturnType<typeof graphCredentials>, options: Options = {}) {
    this.loginUrl = options.loginUrl ?? "https://login.microsoftonline.com";
    this.graphUrl = options.graphUrl ?? "https://graph.microsoft.com/v1.0";
    this.wait = options.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  /** Sends a request, again after a limit or an outage: when Microsoft says how long to wait, exactly that long. */
  private async send(request: () => Promise<AxiosResponse>): Promise<AxiosResponse> {
    for (let attempt = 1; ; attempt++) {
      let answer: AxiosResponse | null = null;
      try { answer = await request(); } catch { /* no answer at all: the same as an outage */ }
      if (answer && !TRY_AGAIN.includes(answer.status)) return answer;
      const asked = Number(answer?.headers?.["retry-after"]) * 1000;
      const pause = asked > 0 ? asked : 1000 * 2 ** (attempt - 1);
      if (attempt === ATTEMPTS || pause > LONGEST_WAIT_MS) {
        throw new CalendarError(answer?.status === 429
          ? "Microsoft is limiting our requests. The next sync tries again"
          : `Microsoft is not available${answer ? ` (HTTP ${answer.status})` : ""}. The next sync tries again`);
      }
      await this.wait(pause);
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value;
    const { tenantId, clientId, clientSecret } = this.credentials;
    if (!tenantId || !clientId || !clientSecret) throw new CalendarError("The Microsoft connection is not set up");
    const form = new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret, scope: "https://graph.microsoft.com/.default" });
    const { status, data } = await this.send(() => this.http.post(`${this.loginUrl}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, form));
    if (status !== 200 || !data?.access_token) throw new CalendarError(`Microsoft refused the connection (HTTP ${status}). CPS IT has to check the app registration`);
    this.token = { value: data.access_token, until: Date.now() + (Number(data.expires_in || 3600) - 300) * 1000 };
    return this.token.value;
  }

  async meetings(mailbox: string, from: string, to: string): Promise<CalendarMeeting[]> {
    const query = new URLSearchParams({
      startDateTime: from, endDateTime: to, $top: "100", $select: "id,seriesMasterId,isCancelled,start,end,attendees,organizer",
    });
    let url: string | undefined = `${this.graphUrl}/users/${encodeURIComponent(mailbox)}/calendarView?${query}`;
    const found: any[] = [];
    for (let page = 1; url; page++) {
      // The address of the next page comes from the answer; our token goes to Microsoft only.
      if (page > MOST_PAGES || !url.startsWith(`${this.graphUrl}/`)) throw new CalendarError("Microsoft sent an answer that could not be read");
      const address: string = url;
      const token = await this.accessToken();
      const { status, data } = await this.send(() => this.http.get(address, {
        headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC", IdType="ImmutableId"' },
      }));
      if (status === 404) throw new CalendarError("Microsoft does not know this mailbox");
      if (status === 401 || status === 403) throw new CalendarError(`Microsoft refused access to this calendar (HTTP ${status}). CPS IT has to check the permission`);
      if (status !== 200 || !Array.isArray(data?.value)) throw new CalendarError(`Microsoft sent an answer that could not be read (HTTP ${status})`);
      found.push(...data.value);
      url = data["@odata.nextLink"];
    }
    return found.map(meetingOf);
  }
}

const utc = (time: any): string => new Date(`${String(time?.dateTime).slice(0, 23)}Z`).toISOString();
function meetingOf(event: any): CalendarMeeting {
  try {
    return {
      eventId: String(event.id), seriesId: event.seriesMasterId ?? null, startsAt: utc(event.start), endsAt: utc(event.end), cancelled: event.isCancelled === true,
      people: [event.organizer, ...(event.attendees ?? []).filter((a: any) => a.type !== "resource")]
        .map((p: any) => String(p?.emailAddress?.address ?? "").trim().toLowerCase()).filter(Boolean),
    };
  } catch {
    throw new CalendarError("Microsoft sent a meeting that could not be read");
  }
}

/** The calendars of a test: an address with its meetings, or with the error reading it gives. An address that is not in it is unknown. */
export class MockCalendarClient implements CalendarClient {
  constructor(private readonly calendars: Record<string, CalendarMeeting[] | CalendarError> = {}) {}
  async meetings(mailbox: string, from: string, to: string): Promise<CalendarMeeting[]> {
    const calendar = this.calendars[mailbox];
    if (!calendar) throw new CalendarError("Microsoft does not know this mailbox");
    if (calendar instanceof CalendarError) throw calendar;
    return calendar.filter((m) => m.endsAt > from && m.startsAt < to);
  }
}

/** The client for the setting MICROSOFT_CALENDAR_DRIVER; null while the calendars are not connected. */
export function calendarClient(): CalendarClient | null {
  const driver = calendarDriver();
  if (driver === "graph") return new GraphCalendarClient(graphCredentials());
  const file = process.env.MICROSOFT_CALENDAR_MOCK_FILE;
  if (driver === "mock" && file && process.env.NODE_ENV !== "production") return new MockCalendarClient(JSON.parse(fs.readFileSync(file, "utf8")));
  return null;
}
