-- Step 1: Update foreign key from ON DELETE SET NULL to ON DELETE RESTRICT
ALTER TABLE "audit_logs" DROP CONSTRAINT IF EXISTS "audit_logs_user_id_fkey";

ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Step 2: Trigger function preventing UPDATE and DELETE
CREATE OR REPLACE FUNCTION prevent_audit_logs_modification()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Audit logs are immutable: % operations are prohibited on audit_logs', TG_OP;
END;
$$ LANGUAGE plpgsql;

-- Step 3: Row trigger on BEFORE UPDATE OR DELETE
DROP TRIGGER IF EXISTS audit_logs_immutable_trigger ON "audit_logs";
CREATE TRIGGER audit_logs_immutable_trigger
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_logs_modification();

-- Step 4: Statement trigger on BEFORE TRUNCATE
DROP TRIGGER IF EXISTS audit_logs_truncate_trigger ON "audit_logs";
CREATE TRIGGER audit_logs_truncate_trigger
BEFORE TRUNCATE ON "audit_logs"
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_audit_logs_modification();
