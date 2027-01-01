import type { ScheduledJob } from "../worker.js";

const jobs: ScheduledJob[] = [
  { path: "/api/auth/cron/anonymise-leavers", at: "0 3 * * *" },
  { path: "/api/clinicians/cron/basic-info-reminders", at: "0 6 * * *" },
];
export default jobs;
