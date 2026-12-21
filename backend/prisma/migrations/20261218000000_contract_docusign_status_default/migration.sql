-- Module 04 CON 03 (§6.1): align the parity `contracts.docusign_status` default to the canonical
-- spec status set (pending | sent | signed | expired). The runtime store is the JSON app_records
-- layer; this keeps the parity table honest. Existing "unsent" rows are normalised to "pending".
ALTER TABLE "contracts" ALTER COLUMN "docusign_status" SET DEFAULT 'pending';
UPDATE "contracts" SET "docusign_status" = 'pending' WHERE "docusign_status" IS NULL OR "docusign_status" = 'unsent';
UPDATE "contracts" SET "docusign_status" = 'signed'  WHERE "docusign_status" = 'completed';
UPDATE "contracts" SET "docusign_status" = 'expired' WHERE "docusign_status" IN ('declined', 'voided');
