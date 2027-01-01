# CPS — Vercel Deployment (two projects from one repo)

Two Vercel projects point at the same repo with different **Root Directory** settings:

| Project  | Root Directory | Build                               | Output |
|----------|----------------|-------------------------------------|--------|
| Frontend | `frontend`     | `npm run build` (Vite)              | `dist` |
| Backend  | `backend`      | `npx prisma generate && npm run build` | serverless function `api/index` |

Both have a `vercel.json` committed in their root directory.

---

## Frontend project (Root Directory = `frontend`)
- `frontend/vercel.json`: framework `vite`, SPA rewrite `/(.*) → /index.html` so React-Router client routes resolve.
- API base URL is **env-driven** (`frontend/src/services/api/client.ts`): `VITE_API_URL` (falls back to `http://localhost:5000/api` for local dev). **Set `VITE_API_URL` to the backend project's URL** (e.g. `https://<backend>.vercel.app/api`). Nothing is hardcoded.
- **Rollup/npm note:** the committed `frontend/package-lock.json` *already* contains the full installable entry for `@rollup/rollup-linux-x64-gnu` (resolved + integrity), so the npm optional-deps bug (npm/cli#4828) does **not** affect this repo — no lockfile regen was needed. If it ever recurs, delete `frontend/package-lock.json` + `node_modules` and run `npm install` to regenerate.

**Env vars (Frontend project):** `VITE_API_URL` (+ any `VITE_*RECAPTCHA*`/captcha site keys the login uses, e.g. `VITE_RECAPTCHA_SITE_KEY`).

---

## Backend project (Root Directory = `backend`)
`backend/vercel.json`: `buildCommand` runs `prisma generate` then the TS build; `rewrites` route every path to the `/api` function; `crons` drive the scheduled jobs.

- **Serverless handler:** `backend/api/index.ts` imports the Express app from `server.ts` and exports it as the default `@vercel/node` handler. `server.ts` only calls `app.listen` / the boot-time schema-ensure / the interval schedulers when it is the main module **and** `VERCEL` is unset — so importing it serverless does none of those.
- **Prisma:** `schema.prisma` `binaryTargets = ["native", "rhel-openssl-3.0.x"]` (local + Lambda runtime). `prisma generate` runs in the build. The `PrismaClient` is a global singleton (`lib/prisma.ts`), and the raw `pg` layer is a global pooled singleton (`config/db.ts` → `globalThis.__cpsPgPool`), both reused across invocations.
- **Connection pooler (recommended):** serverless opens many short-lived connections — put a pooler in front of Postgres (AWS RDS Proxy, PgBouncer, or Prisma Accelerate) and set `DATABASE_URL` to the pooled endpoint. Not hardcoded.
- **Boot schema "ensure":** gated off on Vercel. Run migrations once from CI/locally: `npm run db:deploy` (prisma migrate deploy + email-hash backfill). The app-records tables are ensured on a normal (non-Vercel) boot.
- **Dependencies:** `@vercel/blob` (`^2.9.0`, runtime — object-store driver + client-upload token) and `@vercel/node` (`^38.0.0`, dev — handler types) are in `backend/package.json` so Vercel bundles them. The blob SDK is only *imported* when `STORAGE_DRIVER=blob`, so local/dev never loads it.
- **Uploads:** `STORAGE_DRIVER` selects the storage of client documents and other general uploads. Default/local = `LocalDiskStorageService` (writes `backend/uploads`). On Vercel set `STORAGE_DRIVER=blob` → `ObjectStoreStorageService` (Vercel Blob; `BLOB_READ_WRITE_TOKEN` and `BLOB_PUBLIC_BASE_URL`). What goes there is **public to whoever has the address**.
- **Compliance files (CMP 11, section 10 pt9):** passports, DBS certificates and the like never go to that store, and neither do the files of training (TRN 12: originals, reflections, MHRA documents and resources). `services/privateStorage.ts` keeps them in a private one, chosen by `PRIVATE_STORAGE_DRIVER` (without it: `STORAGE_DRIVER`). Until it is set up, uploading and opening these files is refused with `503`; there is no fallback to a public address.
  - `s3`, as SOW 16.1 says: `PRIVATE_S3_BUCKET` and `AWS_REGION`, with credentials from the AWS default chain (a task role on AWS, or `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`). Block all public access on the bucket. The role needs `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `compliance/*` and `training/*`, and `s3:ListBucket`, without which a missing file is reported as a refusal. Objects are encrypted (SSE-S3). On Vercel a request cannot be larger than about 4.5 MB, so larger files need the API on AWS, or `blob`.
  - `blob`: a Vercel Blob store **created with private access**, with its own token in `PRIVATE_BLOB_READ_WRITE_TOKEN`. The token of the public store is not accepted. The browser sends the file straight to this store: `POST /api/v1/compliance/clinicians/:id/documents/blob-upload-token` gives a path in the clinician's own folder and a token that writes that one file, once. The path is then recorded as `fileUrl`, and the API reads the file back and checks its content. Training files go through the API whatever the store, so on Vercel they are limited to about 4.5 MB.
  - `local`: `backend/uploads` on a server with a disk of its own. `/uploads` never serves these files. Refused on Vercel.
  - **Files stored before this:** `npm run compliance:move-files` in `backend` says how many there are; `-- --execute --database=<name>` copies each to the private store, points its records at the copy and deletes the original. Keep the settings of the old store next to the new ones while it runs.
  - **Bulk upload (CMP 03):** `POST /api/v1/compliance/bulk-upload` takes up to 50 files and 250 MB in one request, kept in the system's temporary folder until it is answered. A reverse proxy in front of the API must allow a body of that size (nginx: `client_max_body_size 251m`) and enough time to receive it. With the `blob` store the browser sends each file there first and the request carries only the paths; the API reads each file back to check its content.
  - **Importing the compliance trackers (CMP 12, one-off):** `npm run compliance:import -- tracker.xlsx` in `backend` reports what it would do; `--execute --database=<name>` writes to the named database. Run it on the test environment first, and on production only once the DPIA covers these documents (Module 06 section 10 pt19). The tracker holds personal data: keep it out of the repository. The column headings and status words it understands are in `config/complianceCatalogue.ts`.
  - **Opening compliance files (CMP 11):** the API never returns a stored address. A file is opened through `GET /api/v1/compliance/files/:token`, which checks the user, logs the opening and streams the file, whatever the store. Nothing else opens it: the store itself refuses anybody without credentials.
- **External read of compliance (CMP 14):** `GET /api/v1/external/compliance` gives another system the name and type of each current clinician, their percentage, and the type, status and expiry date of each required document. No files. It needs `Authorization: Bearer <key>` with a key from `EXTERNAL_API_KEYS` that has the scope `read:compliance`; only the SHA-256 of the key is kept there. While the variable is empty, everybody is refused. This stands in for service accounts until they are built.
- **Daily compliance job (CMP 07, CMP 08):** `/api/clinicians/cron/compliance-expiry` runs at 06:00 UK time. Vercel Cron counts in UTC, so it is called at 05:00 and at 06:00 UTC, and a `GET` before 06:00 UK time does nothing; the second call in summer finds nothing left to send. A `POST` with the same secret runs it at any time. It marks expired documents, then sends the reminders to clinicians, the alerts to their ops managers and, on Mondays, the summary to Compliance and Training. It uses the `EMAIL_*` settings. Each message is recorded in `compliance_reminders_sent` as `pending` just before it is sent and as `sent` once the mail server has it, so running the job again sends nothing twice. What could not be sent goes with the next run, and so does a message that was cut off: it is still `pending` after 15 minutes. (Cut off between the mail server's answer and the record, it can arrive twice; it is never lost.) On Vercel the job stops sending after 45 seconds, before the function is ended at 60; the rest goes with the next run. The answer counts `sent`, `failed`, `noRecipient` and `postponed` for each kind. The days of the clinician's reminders are in the document catalogue and can be changed there.
  - **On AWS:** the specification (Module 06 section 10 pt13) names node-cron in the background worker. That worker is `backend/worker.ts`: it runs this job at 06:00 with the time zone `Europe/London`, and again at 07:00 and 08:00 for what could not be sent or was cut off. Where it runs, the two entries in `vercel.json` can go.
  - **First run after the tracker import:** every clinician with a document that has expired or is about to gets an email for each. Import with `EMAIL_*` pointing at a test mail server first, and check the dates before the real one is set.
- **Daily training job (TRN 01, TRN 05, TRN 06, TRN 08, TRN 10, TRN 14):** `/api/v1/training/cron/daily` runs at 06:00 UK time, in the same way as the compliance job above: called at 05:00 and 06:00 UTC, a `GET` before 06:00 UK time does nothing, a `POST` runs at any time. It marks a booked session whose day went by and that was not cancelled as attended (shown as confirmed by the system until a person confirms it), marks the month that ended last as missed for each clinician who was in service all month and had no supervision session in it, marks reflections overdue on day 7, and then sends the reminders to clinicians and the alerts to Compliance and Training, ops managers and directors. It uses the `EMAIL_*` settings. What was sent is kept in `training_notices_sent`, so running it again sends nothing twice; what could not be sent goes with the next run. The numbers are in `backend/config/trainingConfig.ts`. It also gives the MHRA alerts of the last 90 days to clinicians who started since, and makes up for months in which it did not run at all.
  - **Past bookings:** `/api/v1/training/cron/past-sessions` marks those of the day that ended just after midnight (in `vercel.json` at 00:05 UTC, which is 01:05 in summer), so they do not wait for 06:00. The daily job does it again, for a night on which this one did not run.
  - **A new MHRA alert or resource** is emailed when it is created. That request waits up to 20 seconds for the mail server; the rest goes with the daily job.
  - **On AWS:** as for the compliance job, node-cron in the background worker calls it once a day at 06:00 `Europe/London`, and its two entries in `vercel.json` go.
  - **Before the first run:** enter or import the sessions of the last month first. Otherwise every clinician is red for it. A session entered later for that month takes the red away. Mark the sessions that were missed too: every other past booking becomes green with the first run.
- **Rule 20 (TRN 11):** `/api/v1/training/cron/absence-notices` runs at 07:00 UK time, called at 06:00 and 07:00 UTC in the same way. Whoever has a meeting that day with a clinician who is on approved leave or sick is told, by email and in the platform, and nobody else. An absence recorded for the same day is told at once: the notification in the platform is stored with the leave, and the email is sent after the reply, so the request does not wait for the mail server. An email that was not finished, because the server stopped, goes with the next run of this job or, from 07:00 on, of the calendar sync. On Vercel without a run every 30 minutes that can be the next day, when the absence is over; the notification in the platform is there either way. Until Module 08 is there the absences come from the leave log on the clinician record.
- **Calendar sync (TRN 02):** `/api/v1/training/cron/calendar-sync` reads the supervisors' Outlook and Teams calendars. A meeting to come books the clinician's session for that month (amber), and the booking moves or is cancelled with the meeting. It never marks a session attended or missed, and never changes what a person set; the rules are at the top of `backend/lib/calendarBookings.ts`. Past bookings are for the job after midnight. **Not connected yet:** it needs an app registration with admin consent and the list of mailboxes from CPS IT (Module 07 section 10 pt24). Without them it reads nothing and answers `connected: false`; everything else works.
  - **To connect:** the application permission `Calendars.ReadBasic.All`, limited by CPS IT to the mailboxes on the list; then `MICROSOFT_CALENDAR_DRIVER=graph`, `MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` and `MICROSOFT_CALENDAR_MAILBOXES` (addresses with a comma between them; each has to be the login address of a CPS user). Test it in a Microsoft test tenant first: until now it has only run against a local server.
  - **Every 30 minutes is not in `vercel.json` on purpose.** On the Hobby plan of Vercel a job may run once a day, and an entry that runs more often makes the whole deployment fail. On the Pro plan add `{ "path": "/api/v1/training/cron/calendar-sync", "schedule": "*/30 * * * *" }`. On AWS node-cron in the background worker calls it every 30 minutes (`backend/jobs/training.ts`). Until one of the two is in place the calendars are not read by themselves.
- **Background jobs:** `crons` in `backend/vercel.json` call the existing `CRON_SECRET`-guarded endpoints — `/api/clinicians/cron/compliance-expiry` (05:00 and 06:00), `/api/clinicians/cron/basic-info-reminders` (06:00), `/api/v1/training/cron/past-sessions` (00:05), `/api/v1/training/cron/daily` (05:00 and 06:00), `/api/v1/training/cron/absence-notices` (06:00 and 07:00), and `/api/auth/cron/anonymise-leavers` (03:00). All six accept **both GET and POST** with `Authorization: Bearer <CRON_SECRET>` via `safeEqualSecret`; Vercel Cron issues **GET** and sends that bearer automatically when `CRON_SECRET` is set. The in-memory `setInterval` sweeps (rate-limiter cleanup, rota-gap) are **no-ops on Vercel**; correctness is preserved by the DB-backed `auth_rate_limits` table.

### Releasing the Module 07 data model (`20261227000000_module07_training_data_model`)

This migration moves supervision sessions and CPPE out of `app_records`. A version from before it no longer finds them, and what it saves after the move is not moved.

**It is never applied by starting the server.** In production (`NODE_ENV=production`) and on Vercel a server on a database without these tables stops and names this command; on a local or test database it applies them itself, one server at a time. **With Docker** the container runs `npm run db:deploy` each time it starts (`deployment/docker/docker-entrypoint.sh`), so there the first start of the new image is step 4: do steps 1 to 3 before it.

1. **Rehearse on staging with a copy of the live data.** This has not been done yet. Do all the steps below there, the way back included, and note how long step 4 takes: it locks `app_records` meanwhile.
2. Make a backup of the database.
3. Stop the old version, or stop people from saving in it.
4. Run `npm run db:deploy`. It applies the four Module 07 migrations, and those of Module 06 that are not there yet.
5. Run the counts below. Prisma does not print the warnings of the migration.
6. Start the new version.

```sql
-- Supervision records that could not be moved (no such clinician, or a bad id). Expected: 0.
SELECT count(*) FROM app_records WHERE model = 'ClinicianSupervisionLog';
-- CPPE that could not be moved, or that an old version saved after the move. Expected: 0.
SELECT count(*) FROM app_records WHERE model = 'Clinician' AND data ? 'cppeStatus';
-- Reflections that were submitted but whose text was never stored. A list for CPS.
SELECT count(*) FROM supervisions WHERE reflection_status <> 'completed' AND (reflection_submitted_at IS NOT NULL OR legacy_fields ? 'reflectionSubmittedAt');
-- Entries of the earlier log: they have a colour and no status, because attendance was not recorded. About 1,194 in the
-- live data. The screens call them "Older entry, attendance not recorded", and they give no colour on the tracker. Nobody
-- guesses a status for them: a person can add the date, the type and the status of one.
SELECT count(*) FROM supervisions WHERE status IS NULL;
-- Clinicians who are exempt from CPPE and also enrolled or completed. A list for CPS.
SELECT count(*) FROM cppe_records WHERE exempt AND (enrolled OR completed);
```

If an old version did save a session after the move, run the file once more. It is safe to repeat, and moves only what is new:
`npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261227000000_module07_training_data_model/migration.sql`.
A CPPE status saved that way stays in `app_records` and has to be entered again by a person.

`training_app_records_legacy` keeps every record as it was before the move. It holds clinical notes: drop it once CPS has checked the move. Without it there is no way back.

**The way back.** With the application stopped: `psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f prisma/rollback/module07_restore.sql`, then start the version from before. It puts every supervision log and CPPE status back as it was, and moves the tables of Module 07 to the schema `module07_removed` with everything in them; nothing is deleted. What was entered after the release is only there, and the script says how many sessions that is. Afterwards `npm run db:deploy` can apply the release again; that starts from the old records, not from `module07_removed`.

### Env vars to set in the BACKEND Vercel project
**Required (a missing one is the likely cause of the current 500 `FUNCTION_INVOCATION_FAILED`):**
- `DATABASE_URL` — Postgres (pooled endpoint recommended)
- `JWT_SECRET`
- `EMAIL_HASH_KEY` (64 hex), `EMAIL_ENC_KEY` (64 hex, different from the hash key) — validated at boot; missing → crash
- `CRON_SECRET`
- Email: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (or the legacy `EMAIL_HOST`/`EMAIL_PORT`/`EMAIL_USER`/`EMAIL_PASS`/`EMAIL_FROM`). The account and compliance rejection emails (CMP 02) read the `EMAIL_*` names only, so set those.
- Uploads: `STORAGE_DRIVER=blob` + `BLOB_READ_WRITE_TOKEN` + `BLOB_PUBLIC_BASE_URL`
- Compliance files: `PRIVATE_STORAGE_DRIVER=s3` + `PRIVATE_S3_BUCKET` + `AWS_REGION`, or `PRIVATE_STORAGE_DRIVER=blob` + `PRIVATE_BLOB_READ_WRITE_TOKEN` (a second store, private)

**Recommended / feature-dependent:**
- `VERCEL` is set automatically by Vercel.
- `CLIENT_URL` / `FRONTEND_URL` / `CLINICIAN_PORTAL_URL` (CORS + links), `COOKIE_DOMAIN`, `COOKIE_SECRET`, `CSRF_SECRET`, `CSRF_ENABLED`, `ENABLE_COOKIE_AUTH`, `TRUST_PROXY`
- CAPTCHA: `CAPTCHA_PROVIDER` + the chosen provider's secret (`RECAPTCHA_SECRET_KEY` / `TURNSTILE_SECRET_KEY` / `HCAPTCHA_SECRET_KEY`)
- Rate-limit tuning: `LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_CAPTCHA_THRESHOLD`, `LOGIN_WINDOW_MINUTES`, `LOGIN_BLOCK_MINUTES`
- GDPR: `GDPR_ANONYMISE_AFTER_YEARS`, `DOCUMENT_RETENTION_PURGE_ENABLED` (keep off unless approved)
- External systems: `EXTERNAL_API_KEYS` (see above; leave empty while no system reads from the API)
- Integrations (optional): `DISABLE_INTEGRATIONS`, Xero (`XERO_*`), `REDIS_URL`, Microsoft calendars (`MICROSOFT_*`, see above)
- `STORAGE_BASE_URL` (only for the local-disk driver), `PORT` (local only; ignored on Vercel)
- Not needed in prod runtime: `SEED_PASSWORD`, `TEST_PASSWORD`, `TEST_DATABASE_URL` (tests/seed only)

---

## Remaining Vercel DASHBOARD steps (per project)
1. **Create two projects** from this repo. Set **Root Directory** = `frontend` for one, `backend` for the other (Settings → General → Root Directory). This is the actual fix for the frontend Rollup/deploy issue and the backend 500.
2. **Frontend project env:** `VITE_API_URL = https://<backend-project>.vercel.app/api` (+ any `VITE_*` captcha site keys).
3. **Backend project env:** set all **Required** vars above, plus `STORAGE_DRIVER=blob` and `BLOB_READ_WRITE_TOKEN` (create a Blob store under Storage → Blob, which provisions the token).
4. **Crons** are declared in `backend/vercel.json` (times are UTC: compliance-expiry 05:00 and 06:00, basic-info-reminders 06:00, training daily 05:00 and 06:00, absence-notices 06:00 and 07:00, anonymise-leavers 03:00). Setting `CRON_SECRET` is what makes Vercel attach the `Authorization: Bearer` header.
5. **Deploy branch:** this work is on `chore/vercel-deploy` (local only, not pushed). Deploy from whichever branch you promote; nothing here force-sets a production branch.

## What can only be confirmed after a deploy
- Cold-start latency and the Prisma `rhel-openssl-3.0.x` engine loading on the Lambda runtime.
- Uploads to a real store: Vercel Blob for general uploads, and the private S3 bucket or private Blob store for compliance files. The tests use a stand-in on the same computer.
- Vercel Cron actually invoking the GET endpoints with the `CRON_SECRET` bearer.
