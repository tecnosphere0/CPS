import type { ScheduledJob } from "../worker.js";

// 06:00 UK time (section 10 pt13). The two later runs send what failed or was cut off at 06:00; nothing is sent twice.
const jobs: ScheduledJob[] = [
  { path: "/api/clinicians/cron/compliance-expiry", at: "0 6,7,8 * * *" },
];
export default jobs;
