import type { ScheduledJob } from "../worker.js";

// UK time. The calendars are read every 30 minutes (TRN 02); from 07:00 on that run also sends the absence emails (TRN 11) that were not finished.
const jobs: ScheduledJob[] = [
  { path: "/api/v1/training/cron/past-sessions", at: "5 0 * * *" },
  { path: "/api/v1/training/cron/calendar-sync", at: "*/30 * * * *" },
  { path: "/api/v1/training/cron/daily", at: "0 6 * * *" },
  { path: "/api/v1/training/cron/absence-notices", at: "0 7 * * *" },
];
export default jobs;
