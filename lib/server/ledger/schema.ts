/**
 * Shadow ledger schema (ADR-015, ADR-016 §2). Double-entry and append-only.
 *
 * - Amounts are integer cents (bigint), never floats. Signed: a positive
 *   posting is a debit, a negative posting is a credit.
 * - Postings in one journal entry must sum to zero. Postgres enforces this at
 *   commit, along with append-only rules, in the hand-written migration
 *   `drizzle/0001_ledger_integrity.sql`. App code checks too, but the
 *   database is the guarantee.
 * - There is no stored balance anywhere. A balance is SUM(postings).
 * - This is Fortify's record of what it understood happened, never the
 *   number a user is shown as spendable. Dwolla and Plaid stay authoritative
 *   (ADR-015).
 */
import { sql } from 'drizzle-orm'
import {
	type AnyPgColumn,
	bigint,
	check,
	foreignKey,
	index,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core'

export const LEDGER_ACCOUNT_KINDS = [
	'user_bank', // a user's linked bank account (Appwrite Bank row)
	'user_balance', // a user's Dwolla Balance
	'clearing', // internal: money in flight between accounts
	'fees', // internal: fees charged or paid
] as const
export type LedgerAccountKind = (typeof LEDGER_ACCOUNT_KINDS)[number]

export const accounts = pgTable(
	'accounts',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		kind: text('kind').$type<LedgerAccountKind>().notNull(),
		name: text('name').notNull(),
		// References back to Appwrite rather than duplicating their data.
		appwriteUserId: text('appwrite_user_id'),
		appwriteBankId: text('appwrite_bank_id'),
		// Stable key for internal accounts, e.g. 'clearing:dwolla'.
		code: text('code'),
		createdAt: timestamp('created_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		check(
			'accounts_kind_check',
			sql`${t.kind} in ('user_bank', 'user_balance', 'clearing', 'fees')`,
		),
		// User-owned accounts point at a user; internal accounts have a code.
		check(
			'accounts_owner_check',
			sql`(${t.kind} in ('user_bank', 'user_balance') and ${t.appwriteUserId} is not null)
				or (${t.kind} in ('clearing', 'fees') and ${t.code} is not null)`,
		),
		// One ledger account per linked bank, and per internal code.
		uniqueIndex('accounts_appwrite_bank_id_key')
			.on(t.appwriteBankId)
			.where(sql`${t.appwriteBankId} is not null`),
		uniqueIndex('accounts_code_key')
			.on(t.code)
			.where(sql`${t.code} is not null`),
		index('accounts_appwrite_user_id_idx').on(t.appwriteUserId),
	],
)

/**
 * Transfer lifecycle (ADR-017 and its 2026-11-02 amendment). Statuses and
 * the allowed (from, to) pairs are rows, seeded by migration, not code:
 * changing a rule is a migration that edits these tables. Postgres enforces
 * them (drizzle/0003_transfer_lifecycle_rules.sql).
 */
export const TRANSFER_STATUSES = [
	'initiated',
	'pending_clearing',
	'settled',
	'returned',
	'failed',
] as const
export type TransferStatus = (typeof TRANSFER_STATUSES)[number]

export const transferStatuses = pgTable('transfer_statuses', {
	status: text('status').$type<TransferStatus>().primaryKey(),
})

export const transferStatusTransitions = pgTable(
	'transfer_status_transitions',
	{
		fromStatus: text('from_status')
			.$type<TransferStatus>()
			.notNull()
			.references(() => transferStatuses.status),
		toStatus: text('to_status')
			.$type<TransferStatus>()
			.notNull()
			.references(() => transferStatuses.status),
	},
	(t) => [primaryKey({ columns: [t.fromStatus, t.toStatus] })],
)

/**
 * A transfer is one *initiating* entry (sender -> clearing) that carries the
 * idempotency key, lifecycle status, receiver and Dwolla reference. Later
 * settlement and reversal entries point back to it with parent_entry_id and
 * carry none of those. Entries that aren't transfers (fees, adjustments)
 * have neither status nor parent.
 */
export const journalEntries = pgTable(
	'journal_entries',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		description: text('description').notNull(),
		occurredAt: timestamp('occurred_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
		createdAt: timestamp('created_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
		// Initiating transfer entries only (ADR-017).
		status: text('status')
			.$type<TransferStatus>()
			.references(() => transferStatuses.status),
		idempotencyKey: text('idempotency_key'),
		receiverAccountId: uuid('receiver_account_id').references(
			() => accounts.id,
			{ onDelete: 'restrict' },
		),
		// The Dwolla transfer URL, set when the transfer is submitted.
		externalRef: text('external_ref'),
		// Settlement and reversal entries only.
		parentEntryId: uuid('parent_entry_id').references(
			(): AnyPgColumn => journalEntries.id,
			{ onDelete: 'restrict' },
		),
	},
	(t) => [
		uniqueIndex('journal_entries_idempotency_key_key')
			.on(t.idempotencyKey)
			.where(sql`${t.idempotencyKey} is not null`),
		uniqueIndex('journal_entries_external_ref_key')
			.on(t.externalRef)
			.where(sql`${t.externalRef} is not null`),
		index('journal_entries_parent_entry_id_idx').on(t.parentEntryId),
		// An initiating transfer has status, key and receiver together.
		check(
			'journal_entries_transfer_fields_check',
			sql`(${t.status} is null and ${t.idempotencyKey} is null and ${t.receiverAccountId} is null and ${t.externalRef} is null)
				or (${t.status} is not null and ${t.idempotencyKey} is not null and ${t.receiverAccountId} is not null)`,
		),
		// Child entries never carry lifecycle fields.
		check(
			'journal_entries_child_check',
			sql`${t.parentEntryId} is null or ${t.status} is null`,
		),
	],
)

export const postings = pgTable(
	'postings',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		journalEntryId: uuid('journal_entry_id')
			.notNull()
			.references(() => journalEntries.id, { onDelete: 'restrict' }),
		accountId: uuid('account_id')
			.notNull()
			.references(() => accounts.id, { onDelete: 'restrict' }),
		// mode 'number' is exact up to 2^53 cents (~$90 trillion).
		amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
		createdAt: timestamp('created_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		check('postings_amount_nonzero', sql`${t.amountCents} <> 0`),
		index('postings_journal_entry_id_idx').on(t.journalEntryId),
		index('postings_account_id_idx').on(t.accountId),
	],
)

/** Append-only audit trail of status changes (ADR-017). Inserting a row here
 * is the only way to change a transfer's status. */
export const journalEntryTransitions = pgTable(
	'journal_entry_transitions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		journalEntryId: uuid('journal_entry_id')
			.notNull()
			.references(() => journalEntries.id, { onDelete: 'restrict' }),
		fromStatus: text('from_status').$type<TransferStatus>().notNull(),
		toStatus: text('to_status').$type<TransferStatus>().notNull(),
		reason: text('reason').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		// Only pairs listed in transfer_status_transitions can be recorded.
		foreignKey({
			name: 'journal_entry_transitions_allowed_fk',
			columns: [t.fromStatus, t.toStatus],
			foreignColumns: [
				transferStatusTransitions.fromStatus,
				transferStatusTransitions.toStatus,
			],
		}),
		index('journal_entry_transitions_entry_idx').on(t.journalEntryId),
	],
)

/**
 * Records that need a person to look at them (ADR-019). Created now for late
 * returns: a return after settlement takes money back from a receiver who
 * may already have spent it, so the shortfall must be visible.
 */
export const reconciliationExceptions = pgTable(
	'reconciliation_exceptions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		kind: text('kind').notNull(),
		journalEntryId: uuid('journal_entry_id')
			.notNull()
			.references(() => journalEntries.id, { onDelete: 'restrict' }),
		detail: text('detail').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
		resolvedAt: timestamp('resolved_at', { withTimezone: true }),
	},
	(t) => [
		index('reconciliation_exceptions_open_idx')
			.on(t.createdAt)
			.where(sql`${t.resolvedAt} is null`),
	],
)

/**
 * Dwolla webhook events already processed (ADR-017). Dwolla can deliver the
 * same event more than once and recommends deduplicating by event id; the
 * primary key makes recording one idempotent.
 */
export const processedWebhookEvents = pgTable('processed_webhook_events', {
	eventId: text('event_id').primaryKey(),
	topic: text('topic').notNull(),
	// What processing did: a transition, nothing to do, or not our transfer.
	outcome: text('outcome').notNull(),
	processedAt: timestamp('processed_at', { withTimezone: true })
		.notNull()
		.defaultNow(),
})
