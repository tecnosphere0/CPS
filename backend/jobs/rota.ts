import type { ScheduledJob } from "../worker.js";

// UK time. A gap is looked for every hour, so the 48-hour and 24-hour marks are met to the hour (ROT 07).
const jobs: ScheduledJob[] = [
  { path: "/api/v1/rota/cron/gaps", at: "0 * * * *" },
  { path: "/api/v1/rota/cron/send", at: "0 9 * * *" },
];
export default jobs;
