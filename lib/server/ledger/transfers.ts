/**
 * Transfer lifecycle on the shadow ledger (ADR-017, amended 2026-11-02:
 * clearing-account model).
 *
 *   initiate                             sender   -> clearing (initiating entry)
 *   pending_clearing -> settled          clearing -> receiver
 *   pending_clearing -> returned/failed  clearing -> sender
 *   initiated -> failed                  clearing -> sender
 *   settled -> returned                  receiver -> sender, plus an ADR-019
 *                                        reconciliation exception
 *
 * The initiating entry carries the idempotency key, status, receiver and
 * Dwolla reference. Settlement and reversal entries point back to it with
 * parent_entry_id. Which transitions are allowed is data in Postgres
 * (transfer_status_transitions, drizzle/0003_transfer_lifecycle_rules.sql);
 * which postings each one writes is the TRANSITION_POSTINGS table below.
 */
import { and, eq, gt, lt } from 'drizzle-orm'
import type { LedgerDb } from './db'
import {
	findOrCreateInternalAccount,
	insertPostings,
	LedgerError,
	lockAccounts,
	type LedgerTx,
	writeEntry,
} from './ledger'
import {
	journalEntries,
	journalEntryTransitions,
	postings,
	reconciliationExceptions,
	transferStatusTransitions,
	type TransferStatus,
} from './schema'

export const CLEARING_ACCOUNT = {
	kind: 'clearing',
	code: 'clearing:dwolla',
	name: 'Dwolla transfers in flight',
} as const

type Party = 'sender' | 'receiver' | 'clearing'
type TransitionKey = `${TransferStatus}->${TransferStatus}`

/**
 * The postings written for each allowed transition: money moves from one
 * party to another, or nothing moves. A transition allowed in Postgres but
 * missing here fails loudly rather than silently writing nothing.
 */
export const TRANSITION_POSTINGS: Partial<
	Record<
		TransitionKey,
		{ from: Party; to: Party; exception?: 'late_return' } | null
	>
> = {
	'initiated->pending_clearing': null,
	'initiated->failed': { from: 'clearing', to: 'sender' },
	'pending_clearing->settled': { from: 'clearing', to: 'receiver' },
	'pending_clearing->returned': { from: 'clearing', to: 'sender' },
	'pending_clearing->failed': { from: 'clearing', to: 'sender' },
	'settled->returned': {
		from: 'receiver',
		to: 'sender',
		exception: 'late_return',
	},
}

export type Transfer = {
	id: string
	status: TransferStatus
	senderAccountId: string
	receiverAccountId: string
	clearingAccountId: string
	amountCents: number
	externalRef: string | null
	description: string
}

export type InitiateTransferInput = {
	idempotencyKey: string
	senderAccountId: string
	receiverAccountId: string
	amountCents: number
	description: string
}

/**
 * Records a new transfer as an initiating entry (sender -> clearing) in
 * status 'initiated'. Idempotent on idempotencyKey: a retry returns the
 * original transfer with created = false and writes nothing. Reusing a key
 * for a different transfer is an error.
 */
export async function initiateTransfer(
	db: LedgerDb,
	input: InitiateTransferInput,
): Promise<{ transfer: Transfer; created: boolean }> {
	const { amountCents, senderAccountId, receiverAccountId } = input
	if (!input.idempotencyKey.trim()) {
		throw new LedgerError('A transfer needs an idempotency key')
	}
	if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
		throw new LedgerError(
			`Transfer amount must be positive whole cents, got ${amountCents}`,
		)
	}
	if (senderAccountId === receiverAccountId) {
		throw new LedgerError('Sender and receiver must be different accounts')
	}

	const clearingAccountId = await findOrCreateInternalAccount(
		db,
		CLEARING_ACCOUNT,
	)

	const created = await db.transaction(async (tx) => {
		await lockAccounts(tx, [
			senderAccountId,
			receiverAccountId,
			clearingAccountId,
		])

		// A concurrent retry with the same key waits here on the unique
		// index, then sees the conflict and writes nothing.
		const [entry] = await tx
			.insert(journalEntries)
			.values({
				description: input.description,
				status: 'initiated',
				idempotencyKey: input.idempotencyKey,
				receiverAccountId,
			})
			.onConflictDoNothing()
			.returning({ id: journalEntries.id })
		if (!entry) return false

		await insertPostings(tx, entry.id, [
			{ accountId: clearingAccountId, amountCents },
			{ accountId: senderAccountId, amountCents: -amountCents },
		])
		return true
	})

	const transfer = await getTransferByIdempotencyKey(db, input.idempotencyKey)
	if (!transfer) throw new LedgerError('Transfer could not be recorded')

	if (
		!created &&
		(transfer.senderAccountId !== senderAccountId ||
			transfer.receiverAccountId !== receiverAccountId ||
			transfer.amountCents !== amountCents)
	) {
		throw new LedgerError(
			'This idempotency key was already used for a different transfer',
		)
	}
	return { transfer, created }
}

export type TransitionResult = {
	transfer: Transfer
	changed: boolean
	entryId?: string
	exceptionId?: string
}

/**
 * Moves a transfer to `to`, writing that transition's postings (as a child
 * entry), its audit row, and any reconciliation exception, all in one
 * transaction. Repeating a transition the transfer already made (a
 * duplicate webhook) is a no-op with changed = false. `externalRef` records
 * the Dwolla transfer URL, typically on initiated -> pending_clearing.
 */
export async function transitionTransfer(
	db: LedgerDb,
	input: {
		transferId: string
		to: TransferStatus
		reason: string
		externalRef?: string
	},
): Promise<TransitionResult> {
	const result = await db.transaction(async (tx) => {
		// Serializes concurrent transitions of the same transfer.
		const [locked] = await tx
			.select({ status: journalEntries.status })
			.from(journalEntries)
			.where(eq(journalEntries.id, input.transferId))
			.for('update')
		if (!locked?.status) {
			throw new LedgerError(`${input.transferId} is not a transfer`)
		}
		const from = locked.status
		if (from === input.to) return { changed: false as const }

		const [allowed] = await tx
			.select()
			.from(transferStatusTransitions)
			.where(
				and(
					eq(transferStatusTransitions.fromStatus, from),
					eq(transferStatusTransitions.toStatus, input.to),
				),
			)
		if (!allowed) {
			throw new LedgerError(`A transfer can't move from ${from} to ${input.to}`)
		}

		const key: TransitionKey = `${from}->${input.to}`
		if (!(key in TRANSITION_POSTINGS)) {
			throw new LedgerError(`No posting rule for allowed transition ${key}`)
		}
		const rule = TRANSITION_POSTINGS[key]
		const transfer = await readTransfer(tx, input.transferId)

		if (input.externalRef) {
			await tx
				.update(journalEntries)
				.set({ externalRef: input.externalRef })
				.where(eq(journalEntries.id, input.transferId))
		}

		let entryId: string | undefined
		let exceptionId: string | undefined
		if (rule) {
			const account = (party: Party) =>
				party === 'sender'
					? transfer.senderAccountId
					: party === 'receiver'
						? transfer.receiverAccountId
						: transfer.clearingAccountId

			entryId = await writeEntry(
				tx,
				{
					description: `${transfer.description} (${input.to})`,
					postings: [
						{ accountId: account(rule.to), amountCents: transfer.amountCents },
						{
							accountId: account(rule.from),
							amountCents: -transfer.amountCents,
						},
					],
				},
				{ parentEntryId: input.transferId },
			)

			if (rule.exception) {
				const [exception] = await tx
					.insert(reconciliationExceptions)
					.values({
						kind: rule.exception,
						journalEntryId: input.transferId,
						detail: `${transfer.amountCents} cents returned after settlement and reversed from the receiver's account, which may already have spent it`,
					})
					.returning({ id: reconciliationExceptions.id })
				exceptionId = exception.id
			}
		}

		// The insert is checked against the allowed pairs, and a trigger moves
		// the entry's status.
		await tx.insert(journalEntryTransitions).values({
			journalEntryId: input.transferId,
			fromStatus: from,
			toStatus: input.to,
			reason: input.reason,
		})

		return { changed: true as const, entryId, exceptionId }
	})

	const transfer = await getTransfer(db, input.transferId)
	if (!transfer) throw new LedgerError(`${input.transferId} is not a transfer`)
	return { transfer, ...result }
}

export async function getTransfer(
	db: LedgerDb | LedgerTx,
	transferId: string,
): Promise<Transfer | null> {
	return readTransfer(db, transferId).catch((error) => {
		if (error instanceof LedgerError) return null
		throw error
	})
}

export async function getTransferByIdempotencyKey(
	db: LedgerDb,
	idempotencyKey: string,
): Promise<Transfer | null> {
	const [entry] = await db
		.select({ id: journalEntries.id })
		.from(journalEntries)
		.where(eq(journalEntries.idempotencyKey, idempotencyKey))
	return entry ? getTransfer(db, entry.id) : null
}

/** Looks up a transfer by its Dwolla transfer URL (for webhooks). */
export async function getTransferByExternalRef(
	db: LedgerDb,
	externalRef: string,
): Promise<Transfer | null> {
	const [entry] = await db
		.select({ id: journalEntries.id })
		.from(journalEntries)
		.where(eq(journalEntries.externalRef, externalRef))
	return entry ? getTransfer(db, entry.id) : null
}

/**
 * Rebuilds a transfer from its initiating entry: the negative posting is the
 * sender, the positive one is clearing and gives the amount.
 */
async function readTransfer(
	db: LedgerDb | LedgerTx,
	transferId: string,
): Promise<Transfer> {
	const [entry] = await db
		.select()
		.from(journalEntries)
		.where(eq(journalEntries.id, transferId))
	if (!entry?.status || !entry.receiverAccountId) {
		throw new LedgerError(`${transferId} is not a transfer`)
	}

	const [sender] = await db
		.select()
		.from(postings)
		.where(
			and(eq(postings.journalEntryId, transferId), lt(postings.amountCents, 0)),
		)
	const [clearing] = await db
		.select()
		.from(postings)
		.where(
			and(eq(postings.journalEntryId, transferId), gt(postings.amountCents, 0)),
		)

	return {
		id: entry.id,
		status: entry.status,
		senderAccountId: sender.accountId,
		receiverAccountId: entry.receiverAccountId,
		clearingAccountId: clearing.accountId,
		amountCents: clearing.amountCents,
		externalRef: entry.externalRef,
		description: entry.description,
	}
}
