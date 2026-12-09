-- Audit log is append-only: block UPDATE, DELETE and TRUNCATE at the database level.
CREATE OR REPLACE FUNCTION audit_log_block_changes() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only (% blocked)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_changes();
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_changes();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_block_changes();

-- Issued numbers are also permanent (never reused, never removed).
CREATE OR REPLACE FUNCTION issued_number_block_changes() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."number" = OLD."number" AND NEW."seq" = OLD."seq" THEN
    RETURN NEW; -- allow linking orderId/estimateId
  END IF;
  RAISE EXCEPTION 'IssuedNumber rows cannot be changed or deleted (% blocked)', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER issued_number_guard_update BEFORE UPDATE ON "IssuedNumber"
  FOR EACH ROW EXECUTE FUNCTION issued_number_block_changes();
CREATE TRIGGER issued_number_guard_delete BEFORE DELETE ON "IssuedNumber"
  FOR EACH ROW EXECUTE FUNCTION issued_number_block_changes();

-- Production: the application role should additionally lack UPDATE/DELETE grants on "AuditLog".
-- See infra/db/roles.sql.
