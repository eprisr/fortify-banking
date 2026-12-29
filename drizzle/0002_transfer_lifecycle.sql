CREATE TABLE "journal_entry_transitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"from_status" text NOT NULL,
	"to_status" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reconciliation_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"detail" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "transfer_status_transitions" (
	"from_status" text NOT NULL,
	"to_status" text NOT NULL,
	CONSTRAINT "transfer_status_transitions_from_status_to_status_pk" PRIMARY KEY("from_status","to_status")
);
--> statement-breakpoint
CREATE TABLE "transfer_statuses" (
	"status" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "receiver_account_id" uuid;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "external_ref" text;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "parent_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "journal_entry_transitions" ADD CONSTRAINT "journal_entry_transitions_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_transitions" ADD CONSTRAINT "journal_entry_transitions_allowed_fk" FOREIGN KEY ("from_status","to_status") REFERENCES "public"."transfer_status_transitions"("from_status","to_status") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_exceptions" ADD CONSTRAINT "reconciliation_exceptions_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_status_transitions" ADD CONSTRAINT "transfer_status_transitions_from_status_transfer_statuses_status_fk" FOREIGN KEY ("from_status") REFERENCES "public"."transfer_statuses"("status") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_status_transitions" ADD CONSTRAINT "transfer_status_transitions_to_status_transfer_statuses_status_fk" FOREIGN KEY ("to_status") REFERENCES "public"."transfer_statuses"("status") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "journal_entry_transitions_entry_idx" ON "journal_entry_transitions" USING btree ("journal_entry_id");--> statement-breakpoint
CREATE INDEX "reconciliation_exceptions_open_idx" ON "reconciliation_exceptions" USING btree ("created_at") WHERE "reconciliation_exceptions"."resolved_at" is null;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_status_transfer_statuses_status_fk" FOREIGN KEY ("status") REFERENCES "public"."transfer_statuses"("status") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_receiver_account_id_accounts_id_fk" FOREIGN KEY ("receiver_account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_parent_entry_id_journal_entries_id_fk" FOREIGN KEY ("parent_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_idempotency_key_key" ON "journal_entries" USING btree ("idempotency_key") WHERE "journal_entries"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_external_ref_key" ON "journal_entries" USING btree ("external_ref") WHERE "journal_entries"."external_ref" is not null;--> statement-breakpoint
CREATE INDEX "journal_entries_parent_entry_id_idx" ON "journal_entries" USING btree ("parent_entry_id");--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_transfer_fields_check" CHECK (("journal_entries"."status" is null and "journal_entries"."idempotency_key" is null and "journal_entries"."receiver_account_id" is null and "journal_entries"."external_ref" is null)
				or ("journal_entries"."status" is not null and "journal_entries"."idempotency_key" is not null and "journal_entries"."receiver_account_id" is not null));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_child_check" CHECK ("journal_entries"."parent_entry_id" is null or "journal_entries"."status" is null);