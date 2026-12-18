-- Module 04 (Contract Management) — parity tables for the JSON `app_records` runtime.
-- Self-contained: no FKs to other modules' tables (client_id is polymorphic PCN|Practice).
-- Monetary columns are INTEGER PENCE (BIGINT) — diverges from M02 plain numbers (A-money).

CREATE TABLE "contracts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "title" TEXT,
  "reference" TEXT,
  "client_type" VARCHAR(20),
  "client_id" UUID,
  "client_name" TEXT,
  "contract_type" VARCHAR(20),
  "service" TEXT,
  "status" VARCHAR(20) DEFAULT 'draft',
  "start_date" DATE,
  "end_date" DATE,
  "renewal_date" DATE,
  "renewal_discussion_date" DATE,
  "renewal_term_months" INTEGER DEFAULT 12,
  "auto_renew" BOOLEAN DEFAULT false,
  "renewal_alerts" JSONB DEFAULT '[]',
  "renewal_presentation_status" VARCHAR(20) DEFAULT 'not_started',
  "renewal_presentation" JSONB DEFAULT '{}',
  "docusign_status" VARCHAR(20) DEFAULT 'unsent',
  "docusign_envelope" JSONB DEFAULT '{}',
  "signed_date" DATE,
  "signed_by" UUID,
  "contract_documents" JSONB DEFAULT '[]',
  "currency" VARCHAR(3) DEFAULT 'GBP',
  "contract_value_pence" BIGINT,
  "annual_value_pence" BIGINT,
  "hourly_rate_pence" BIGINT,
  "spend_to_date_pence" BIGINT,
  "required_systems" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "required_experience" TEXT,
  "min_clinicians" INTEGER DEFAULT 0,
  "owner_user_id" UUID,
  "account_manager_id" UUID,
  "reason_secured" TEXT,
  "is_active" BOOLEAN DEFAULT true,
  "notes" TEXT,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) DEFAULT now(),
  CONSTRAINT "contracts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "contract_adjustments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "contract_id" UUID NOT NULL,
  "type" VARCHAR(20),
  "basis" VARCHAR(20),
  "amount" BIGINT,
  "adjusted_spend_pence" BIGINT,
  "start_date" DATE,
  "end_date" DATE,
  "reason" TEXT,
  "approved_by" UUID,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) DEFAULT now(),
  CONSTRAINT "contract_adjustments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "contract_required_skills" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "contract_id" UUID NOT NULL,
  "skill" TEXT,
  "experience_years" INTEGER,
  "level" VARCHAR(20),
  "created_at" TIMESTAMPTZ(6) DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) DEFAULT now(),
  CONSTRAINT "contract_required_skills_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "contract_clinicians" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "contract_id" UUID NOT NULL,
  "clinician_id" UUID,
  "suitability" VARCHAR(20),
  "created_at" TIMESTAMPTZ(6) DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) DEFAULT now(),
  CONSTRAINT "contract_clinicians_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_contracts_client" ON "contracts"("client_id");
CREATE INDEX "idx_contracts_status" ON "contracts"("status");
CREATE INDEX "idx_contracts_renewal" ON "contracts"("renewal_date");
CREATE INDEX "idx_contracts_created_by" ON "contracts"("created_by");
CREATE INDEX "idx_contract_adjustments_contract" ON "contract_adjustments"("contract_id");
CREATE INDEX "idx_contract_required_skills_contract" ON "contract_required_skills"("contract_id");
CREATE INDEX "idx_contract_clinicians_contract" ON "contract_clinicians"("contract_id");
CREATE INDEX "idx_contract_clinicians_clinician" ON "contract_clinicians"("clinician_id");

ALTER TABLE "contract_adjustments" ADD CONSTRAINT "contract_adjustments_contract_id_fkey"
  FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "contract_required_skills" ADD CONSTRAINT "contract_required_skills_contract_id_fkey"
  FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "contract_clinicians" ADD CONSTRAINT "contract_clinicians_contract_id_fkey"
  FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
