-- CreateEnum
CREATE TYPE "Role" AS ENUM ('super_admin', 'director', 'ops_manager', 'finance', 'compliance_training', 'workforce', 'clinician');

-- CreateTable
CREATE TABLE "app_records" (
    "model" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_records_pkey" PRIMARY KEY ("model","id")
);

-- CreateTable
CREATE TABLE "base_patterns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" UUID NOT NULL,
    "surgery_id" UUID NOT NULL,
    "day_of_week" INTEGER NOT NULL,
    "start_time" TIME(6) NOT NULL,
    "end_time" TIME(6) NOT NULL,
    "expected_hours" DECIMAL(4,2) NOT NULL,
    "contract_type" VARCHAR(20),
    "is_active" BOOLEAN DEFAULT true,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "base_patterns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clients" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT,
    "clinical_system" VARCHAR(50),

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinician_compliance_docs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" UUID,
    "doc_name" TEXT NOT NULL,
    "doc_key" TEXT,
    "status" TEXT DEFAULT 'missing',
    "file_url" TEXT,
    "file_name" TEXT,
    "storage_path" TEXT,
    "bucket" TEXT,
    "expiry_date" DATE,
    "mandatory" BOOLEAN DEFAULT true,
    "uploaded_by" TEXT DEFAULT 'clinician',
    "uploaded_at" TIMESTAMPTZ(6),
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "rejected_by" UUID,
    "rejected_at" TIMESTAMPTZ(6),
    "reject_reason" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinician_compliance_docs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinician_leave_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" UUID,
    "leave_type" TEXT,
    "contract" TEXT,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "days" DECIMAL(4,1),
    "approved" BOOLEAN DEFAULT false,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "notes" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinician_leave_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinician_scope_of_practice" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" UUID NOT NULL,
    "workstreams" JSONB NOT NULL DEFAULT '[]',
    "systems_in_use" JSONB NOT NULL DEFAULT '[]',
    "shadowing_available" BOOLEAN NOT NULL DEFAULT false,
    "shadowing_notes" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinician_scope_of_practice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinician_supervision_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" UUID,
    "session_date" DATE NOT NULL,
    "rag_status" TEXT,
    "notes" TEXT,
    "action_items" JSONB DEFAULT '[]',
    "supervisor_id" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinician_supervision_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinicians" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "full_name" TEXT,
    "clinician_type" TEXT,
    "gphc_number" TEXT,
    "smart_card" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address_line1" TEXT,
    "address_line2" TEXT,
    "city" TEXT,
    "postcode" TEXT,
    "emergency_contacts" JSONB DEFAULT '[]',
    "contract_type" TEXT,
    "notice_period" TEXT,
    "working_hours" DECIMAL(5,2) DEFAULT 0,
    "start_date" DATE,
    "end_date" DATE,
    "ops_lead_id" UUID,
    "supervisor_id" UUID,
    "specialisms" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "future_potential" TEXT,
    "scope_workstreams" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "shadowing_available" BOOLEAN DEFAULT false,
    "systems_in_use" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "onboarding" JSONB DEFAULT '{}',
    "cppe_status" JSONB DEFAULT '{}',
    "is_restricted" BOOLEAN DEFAULT false,
    "restrict_reason" TEXT,
    "is_active" BOOLEAN DEFAULT true,
    "notes" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "smartcard" TEXT,
    "leave_balances" JSONB DEFAULT '[]',
    "xero_contact_id" TEXT,

    CONSTRAINT "clinicians_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cover_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "shift_id" UUID,
    "practice_id" TEXT NOT NULL,
    "practice_name" VARCHAR(255),
    "date" DATE NOT NULL,
    "start_time" TIME(6),
    "end_time" TIME(6),
    "hours_needed" DECIMAL(4,2),
    "clinical_system" VARCHAR(20),
    "status" VARCHAR(20) DEFAULT 'open',
    "filled_by" TEXT,
    "email_sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "shift_date" DATE,
    "shift_start" TIME(6),
    "shift_end" TIME(6),
    "rota_shift_id" UUID,

    CONSTRAINT "cover_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hubspot_record_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cps_entity_type" TEXT NOT NULL,
    "cps_entity_id" TEXT NOT NULL,
    "cps_parent_type" TEXT,
    "cps_parent_id" TEXT,
    "contact_bucket" TEXT,
    "hubspot_object_type" TEXT NOT NULL,
    "hubspot_object_id" TEXT,
    "external_key" TEXT NOT NULL,
    "sync_status" TEXT,
    "last_synced_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "provider" TEXT NOT NULL DEFAULT 'hubspot',

    CONSTRAINT "hubspot_record_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_sync_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "idempotency_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "max_retries" INTEGER NOT NULL DEFAULT 3,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(6),
    "locked_by" TEXT,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "integration_sync_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pcns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT,
    "xero_contact_id" TEXT,

    CONSTRAINT "pcns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT,
    "pcn_id" UUID,
    "clinical_system" VARCHAR(50),
    "type" VARCHAR(20),
    "xero_contact_id" TEXT,

    CONSTRAINT "practices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" TEXT NOT NULL,
    "project" TEXT,
    "practice_id" TEXT,
    "type" TEXT,
    "rate" DECIMAL,
    "rate_type" TEXT,
    "vat_percentage" DECIMAL DEFAULT 0.00,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "restricted_clinicians" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "added_by" UUID,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by" UUID,
    "removed_at" TIMESTAMPTZ(6),
    "remove_reason" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "restricted_clinicians_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rota_distributions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" TEXT NOT NULL,
    "client_name" VARCHAR(255),
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "sent_by" TEXT,
    "sent_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "recipient_emails" TEXT[],

    CONSTRAINT "rota_distributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rota_shifts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" UUID NOT NULL,
    "surgery_id" UUID,
    "shift_date" DATE NOT NULL,
    "shift_type" VARCHAR(20) NOT NULL DEFAULT 'working',
    "start_time" TIME(6),
    "end_time" TIME(6),
    "expected_hours" DECIMAL(4,2),
    "is_filled" BOOLEAN DEFAULT false,
    "is_cover" BOOLEAN DEFAULT false,
    "cover_for" UUID,
    "rota_month" INTEGER NOT NULL,
    "rota_year" INTEGER NOT NULL,
    "sent_to_client" BOOLEAN DEFAULT false,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "hourly_rate" DECIMAL(10,2),
    "clinical_system" VARCHAR(100),

    CONSTRAINT "rota_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shifts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" TEXT,
    "practice_id" TEXT NOT NULL,
    "client_id" TEXT,
    "date" DATE NOT NULL,
    "day_of_week" VARCHAR(10),
    "start_time" TIME(6),
    "end_time" TIME(6),
    "hours" DECIMAL(4,2),
    "clinical_system" VARCHAR(20),
    "status" VARCHAR(20) NOT NULL,
    "is_cover" BOOLEAN DEFAULT false,
    "project_code" VARCHAR(10),
    "service_code" VARCHAR(10),
    "original_gap_id" UUID,
    "cover_reason" TEXT,
    "confirmation_received" BOOLEAN DEFAULT false,
    "access_request_needed" BOOLEAN DEFAULT false,
    "client_informed" BOOLEAN DEFAULT false,
    "workstreams_notes" TEXT,
    "clinician_notified" BOOLEAN DEFAULT false,
    "hours_to_cover" DECIMAL(4,2),
    "hours_covered" DECIMAL(4,2),
    "compliance_checked" BOOLEAN DEFAULT false,
    "compliance_override_by" TEXT,
    "compliance_override_reason" TEXT,
    "source" VARCHAR(20),
    "source_leave_id" UUID,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "hourly_rate" DECIMAL(8,2),
    "total_value" DECIMAL(10,2),

    CONSTRAINT "shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surgeries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(255) NOT NULL,
    "pcn_id" UUID,
    "address" TEXT,
    "service_type" VARCHAR(20),
    "is_active" BOOLEAN DEFAULT true,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "surgeries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "time_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" TEXT NOT NULL,
    "shift_id" UUID,
    "clock_in" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clock_out" TIMESTAMPTZ(6),
    "actual_hours" DECIMAL(6,2),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "time_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timesheet_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "timesheet_id" UUID NOT NULL,
    "clinician_id" UUID NOT NULL,
    "surgery_id" UUID,
    "shift_date" DATE NOT NULL,
    "start_time" TIME(6),
    "end_time" TIME(6),
    "actual_hours" DECIMAL(4,2),
    "expected_hours" DECIMAL(4,2),
    "is_cover" BOOLEAN DEFAULT false,
    "project_code" VARCHAR(50),
    "service_code" VARCHAR(20),
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "timesheet_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timesheets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinician_id" UUID NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "status" VARCHAR(20) DEFAULT 'draft',
    "submitted_at" TIMESTAMPTZ(6),
    "approved_at" TIMESTAMPTZ(6),
    "approved_by" UUID,
    "rejected_at" TIMESTAMPTZ(6),
    "rejected_by" UUID,
    "rejection_reason" TEXT,
    "total_hours" DECIMAL(6,2) DEFAULT 0,
    "invoice_sent" BOOLEAN DEFAULT false,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "xero_accrec_invoice_id" TEXT,
    "xero_accpay_invoice_id" TEXT,

    CONSTRAINT "timesheets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "xero_audit_log" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT,
    "action_type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL,
    "performed_by" UUID,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "xero_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "xero_connections" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "tenant_name" TEXT,
    "access_token" TEXT NOT NULL,
    "refresh_token" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "connected_by" UUID,
    "connected_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "xero_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "action" TEXT NOT NULL,
    "entity" TEXT,
    "entity_id" TEXT,
    "ip_address" TEXT,
    "before" JSONB,
    "after" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_base_patterns_active" ON "base_patterns"("is_active", "day_of_week");

-- CreateIndex
CREATE INDEX "idx_ccd_clinician" ON "clinician_compliance_docs"("clinician_id");

-- CreateIndex
CREATE INDEX "idx_ccd_expiry" ON "clinician_compliance_docs"("expiry_date");

-- CreateIndex
CREATE INDEX "idx_ccd_status" ON "clinician_compliance_docs"("status");

-- CreateIndex
CREATE INDEX "idx_cle_clinician" ON "clinician_leave_entries"("clinician_id");

-- CreateIndex
CREATE INDEX "idx_cle_dates" ON "clinician_leave_entries"("start_date", "end_date");

-- CreateIndex
CREATE INDEX "idx_cle_type" ON "clinician_leave_entries"("leave_type");

-- CreateIndex
CREATE UNIQUE INDEX "uq_clinician_scope" ON "clinician_scope_of_practice"("clinician_id");

-- CreateIndex
CREATE INDEX "idx_scope_clinician" ON "clinician_scope_of_practice"("clinician_id");

-- CreateIndex
CREATE INDEX "idx_csl_clinician" ON "clinician_supervision_logs"("clinician_id");

-- CreateIndex
CREATE INDEX "idx_csl_date" ON "clinician_supervision_logs"("session_date");

-- CreateIndex
CREATE INDEX "idx_csl_rag" ON "clinician_supervision_logs"("rag_status");

-- CreateIndex
CREATE INDEX "idx_clinicians_active" ON "clinicians"("is_active");

-- CreateIndex
CREATE INDEX "idx_clinicians_ops_lead" ON "clinicians"("ops_lead_id");

-- CreateIndex
CREATE INDEX "idx_clinicians_restricted" ON "clinicians"("is_restricted");

-- CreateIndex
CREATE INDEX "idx_clinicians_supervisor" ON "clinicians"("supervisor_id");

-- CreateIndex
CREATE INDEX "idx_clinicians_user" ON "clinicians"("user_id");

-- CreateIndex
CREATE INDEX "idx_cover_requests_status_date" ON "cover_requests"("status", "shift_date");

-- CreateIndex
CREATE INDEX "idx_cover_requests_status_date2" ON "cover_requests"("status", "date");

-- CreateIndex
CREATE UNIQUE INDEX "hubspot_record_mappings_external_key_key" ON "hubspot_record_mappings"("external_key");

-- CreateIndex
CREATE INDEX "idx_hubspot_mappings_cps_entity" ON "hubspot_record_mappings"("cps_entity_type", "cps_entity_id");

-- CreateIndex
CREATE INDEX "idx_hubspot_mappings_hubspot_object" ON "hubspot_record_mappings"("hubspot_object_type", "hubspot_object_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_hubspot_mapping" ON "hubspot_record_mappings"("provider", "hubspot_object_type", "external_key");

-- CreateIndex
CREATE UNIQUE INDEX "integration_sync_jobs_idempotency_key_key" ON "integration_sync_jobs"("idempotency_key");

-- CreateIndex
CREATE INDEX "idx_integration_sync_jobs_status_next_attempt" ON "integration_sync_jobs"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "idx_project_mappings_clinician" ON "project_mappings"("clinician_id");

-- CreateIndex
CREATE INDEX "idx_restricted_clinician" ON "restricted_clinicians"("clinician_id", "is_active");

-- CreateIndex
CREATE INDEX "idx_restricted_entity" ON "restricted_clinicians"("entity_type", "entity_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "idx_rota_dist_unique" ON "rota_distributions"("client_id", "month", "year");

-- CreateIndex
CREATE INDEX "idx_rota_shifts_gap" ON "rota_shifts"("is_filled", "shift_type", "shift_date");

-- CreateIndex
CREATE INDEX "idx_rota_shifts_month_year" ON "rota_shifts"("rota_year", "rota_month");

-- CreateIndex
CREATE UNIQUE INDEX "idx_rota_shifts_unique_working" ON "rota_shifts"("clinician_id", "surgery_id", "shift_date", "shift_type");

-- CreateIndex
CREATE INDEX "idx_shifts_clinician_date" ON "shifts"("clinician_id", "date");

-- CreateIndex
CREATE INDEX "idx_shifts_created_by" ON "shifts"("created_by");

-- CreateIndex
CREATE INDEX "idx_shifts_date_practice" ON "shifts"("date", "practice_id");

-- CreateIndex
CREATE INDEX "idx_shifts_status_date" ON "shifts"("status", "date");

-- CreateIndex
CREATE INDEX "idx_surgeries_active" ON "surgeries"("is_active");

-- CreateIndex
CREATE INDEX "idx_surgeries_pcn" ON "surgeries"("pcn_id");

-- CreateIndex
CREATE INDEX "idx_time_entries_clinician" ON "time_entries"("clinician_id");

-- CreateIndex
CREATE INDEX "idx_time_entries_shift" ON "time_entries"("shift_id");

-- CreateIndex
CREATE INDEX "idx_timesheet_entries_clinician" ON "timesheet_entries"("clinician_id", "shift_date");

-- CreateIndex
CREATE INDEX "idx_timesheet_entries_clinician_date" ON "timesheet_entries"("clinician_id", "shift_date");

-- CreateIndex
CREATE INDEX "idx_timesheet_entries_timesheet" ON "timesheet_entries"("timesheet_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_timesheet_entry_shift" ON "timesheet_entries"("timesheet_id", "clinician_id", "surgery_id", "shift_date");

-- CreateIndex
CREATE INDEX "idx_timesheets_clinician_period" ON "timesheets"("clinician_id", "year", "month");

-- CreateIndex
CREATE INDEX "idx_timesheets_created_by" ON "timesheets"("created_by");

-- CreateIndex
CREATE INDEX "idx_timesheets_status" ON "timesheets"("status");

-- CreateIndex
CREATE UNIQUE INDEX "timesheets_clinician_id_month_year_key" ON "timesheets"("clinician_id", "month", "year");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "audit_logs_user_id_idx" ON "audit_logs"("user_id");

-- CreateIndex
CREATE INDEX "audit_logs_entity_entity_id_idx" ON "audit_logs"("entity", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- AddForeignKey
ALTER TABLE "clinician_compliance_docs" ADD CONSTRAINT "clinician_compliance_docs_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_compliance_docs" ADD CONSTRAINT "clinician_compliance_docs_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_compliance_docs" ADD CONSTRAINT "clinician_compliance_docs_rejected_by_fkey" FOREIGN KEY ("rejected_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_leave_entries" ADD CONSTRAINT "clinician_leave_entries_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_leave_entries" ADD CONSTRAINT "clinician_leave_entries_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_leave_entries" ADD CONSTRAINT "clinician_leave_entries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_scope_of_practice" ADD CONSTRAINT "clinician_scope_of_practice_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_scope_of_practice" ADD CONSTRAINT "clinician_scope_of_practice_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_supervision_logs" ADD CONSTRAINT "clinician_supervision_logs_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_supervision_logs" ADD CONSTRAINT "clinician_supervision_logs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinician_supervision_logs" ADD CONSTRAINT "clinician_supervision_logs_supervisor_id_fkey" FOREIGN KEY ("supervisor_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinicians" ADD CONSTRAINT "clinicians_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinicians" ADD CONSTRAINT "clinicians_ops_lead_id_fkey" FOREIGN KEY ("ops_lead_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinicians" ADD CONSTRAINT "clinicians_supervisor_id_fkey" FOREIGN KEY ("supervisor_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "clinicians" ADD CONSTRAINT "clinicians_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "cover_requests" ADD CONSTRAINT "cover_requests_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "shifts"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "restricted_clinicians" ADD CONSTRAINT "restricted_clinicians_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "restricted_clinicians" ADD CONSTRAINT "restricted_clinicians_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "restricted_clinicians" ADD CONSTRAINT "restricted_clinicians_removed_by_fkey" FOREIGN KEY ("removed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_pcn_id_fkey" FOREIGN KEY ("pcn_id") REFERENCES "pcns"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "shifts"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "timesheet_entries" ADD CONSTRAINT "timesheet_entries_timesheet_id_fkey" FOREIGN KEY ("timesheet_id") REFERENCES "timesheets"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "xero_audit_log" ADD CONSTRAINT "xero_audit_log_performed_by_fkey" FOREIGN KEY ("performed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "xero_connections" ADD CONSTRAINT "xero_connections_connected_by_fkey" FOREIGN KEY ("connected_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

