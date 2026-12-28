-- Transfer lifecycle rules (ADR-017, amended 2026-11-02: clearing-account
-- model). Hand-written: drizzle-kit doesn't model seed data or triggers.

-- 1. The rules, as data. Changing what's allowed means a new migration that
--    edits these rows; no code change is needed for Postgres to enforce it.
INSERT INTO transfer_statuses (status) VALUES
	('initiated'), ('pending_clearing'), ('settled'), ('returned'), ('failed');
--> statement-breakpoint
INSERT INTO transfer_status_transitions (from_status, to_status) VALUES
	('initiated', 'pending_clearing'),  -- Dwolla accepted the transfer
	('initiated', 'failed'),            -- Dwolla rejected the create call
	('pending_clearing', 'settled'),    -- funds arrived
	('pending_clearing', 'returned'),   -- ACH return before settlement
	('pending_clearing', 'failed'),     -- Dwolla failed the transfer
	('settled', 'returned');            -- late ACH return, after settlement
--> statement-breakpoint

-- 2. Recording a transition is the only way to change a status. The insert
--    is checked against the allowed pairs by foreign key; this trigger then
--    moves the entry, and fails if the entry isn't actually in from_status.
CREATE FUNCTION ledger_apply_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	UPDATE journal_entries
	SET status = NEW.to_status
	WHERE id = NEW.journal_entry_id AND status = NEW.from_status;

	IF NOT FOUND THEN
		RAISE EXCEPTION 'journal entry % is not a transfer in status %',
			NEW.journal_entry_id, NEW.from_status
			USING ERRCODE = 'check_violation';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entry_transitions_apply
	AFTER INSERT ON journal_entry_transitions
	FOR EACH ROW EXECUTE FUNCTION ledger_apply_transition();
--> statement-breakpoint
CREATE TRIGGER journal_entry_transitions_append_only
	BEFORE UPDATE OR DELETE ON journal_entry_transitions
	FOR EACH ROW EXECUTE FUNCTION ledger_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER journal_entry_transitions_no_truncate
	BEFORE TRUNCATE ON journal_entry_transitions
	FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_mutation();
--> statement-breakpoint

-- 3. Guard journal entries. A transfer starts in 'initiated'. Its status only
--    changes from the transition trigger above (trigger depth > 1), never
--    from a direct UPDATE. Identity fields never change, and the Dwolla
--    reference can be set once.
CREATE FUNCTION ledger_guard_journal_entry() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	parent journal_entries%ROWTYPE;
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW.status IS NOT NULL AND NEW.status <> 'initiated' THEN
			RAISE EXCEPTION 'a transfer must start in status initiated, not %', NEW.status
				USING ERRCODE = 'check_violation';
		END IF;

		IF NEW.parent_entry_id IS NOT NULL THEN
			SELECT * INTO parent FROM journal_entries WHERE id = NEW.parent_entry_id;
			IF parent.status IS NULL OR parent.parent_entry_id IS NOT NULL THEN
				RAISE EXCEPTION 'parent % must be an initiating transfer entry', NEW.parent_entry_id
					USING ERRCODE = 'check_violation';
			END IF;
		END IF;
		RETURN NEW;
	END IF;

	IF NEW.status IS DISTINCT FROM OLD.status AND pg_trigger_depth() < 2 THEN
		RAISE EXCEPTION 'status changes must be recorded in journal_entry_transitions'
			USING ERRCODE = 'restrict_violation';
	END IF;

	IF NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
		OR NEW.receiver_account_id IS DISTINCT FROM OLD.receiver_account_id
		OR NEW.parent_entry_id IS DISTINCT FROM OLD.parent_entry_id
		OR (OLD.external_ref IS NOT NULL AND NEW.external_ref IS DISTINCT FROM OLD.external_ref)
	THEN
		RAISE EXCEPTION 'transfer identity fields on journal entry % cannot change', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_guard
	BEFORE INSERT OR UPDATE ON journal_entries
	FOR EACH ROW EXECUTE FUNCTION ledger_guard_journal_entry();
--> statement-breakpoint

-- 4. Exceptions get resolved (resolved_at), never deleted.
CREATE TRIGGER reconciliation_exceptions_no_delete
	BEFORE DELETE ON reconciliation_exceptions
	FOR EACH ROW EXECUTE FUNCTION ledger_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER reconciliation_exceptions_no_truncate
	BEFORE TRUNCATE ON reconciliation_exceptions
	FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_mutation();
