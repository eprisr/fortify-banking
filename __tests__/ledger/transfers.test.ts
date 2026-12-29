/**
 * @jest-environment node
 *
 * Transfer lifecycle on the shadow ledger (ADR-017, amended 2026-11-02:
 * clearing-account model), against a real Postgres. Runs in its own
 * disposable database (see test/ledger-db.ts).
 */
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import type { LedgerDb } from '@/lib/server/ledger/db'
import {
	findOrCreateBankAccount,
	getAccountBalanceCents,
	LedgerError,
} from '@/lib/server/ledger/ledger'
import * as schema from '@/lib/server/ledger/schema'
import {
	CLEARING_ACCOUNT,
	getTransferByExternalRef,
	initiateTransfer,
	TRANSITION_POSTINGS,
	transitionTransfer,
} from '@/lib/server/ledger/transfers'
import { createLedgerTestDb, describeWithLedgerDb } from '../../test/ledger-db'

describeWithLedgerDb('transfer lifecycle (Postgres)', () => {
	let db: LedgerDb
	let close: () => Promise<void>
	let sender: string
	let receiver: string
	let n = 0

	beforeAll(async () => {
		;({ db, close } = await createLedgerTestDb('transfers'))
	})
	afterAll(async () => {
		await close?.()
	})

	// Fresh accounts per test so balances start at zero.
	beforeEach(async () => {
		n++
		sender = await findOrCreateBankAccount(db, {
			appwriteUserId: `user-s${n}`,
			appwriteBankId: `bank-s${n}`,
			name: 'Sender checking',
		})
		receiver = await findOrCreateBankAccount(db, {
			appwriteUserId: `user-r${n}`,
			appwriteBankId: `bank-r${n}`,
			name: 'Receiver checking',
		})
	})

	const initiate = (amountCents = 2500, idempotencyKey = randomUUID()) =>
		initiateTransfer(db, {
			idempotencyKey,
			senderAccountId: sender,
			receiverAccountId: receiver,
			amountCents,
			description: 'Rent share',
		})

	const balances = async () => ({
		sender: await getAccountBalanceCents(db, sender),
		receiver: await getAccountBalanceCents(db, receiver),
	})

	const submit = (transferId: string) =>
		transitionTransfer(db, {
			transferId,
			to: 'pending_clearing',
			reason: 'Dwolla accepted the transfer',
			externalRef: `https://api-sandbox.dwolla.com/transfers/${transferId}`,
		})

	describe('initiation', () => {
		it('moves money from sender to clearing and starts in initiated', async () => {
			const { transfer, created } = await initiate(2500)

			expect(created).toBe(true)
			expect(transfer).toMatchObject({
				status: 'initiated',
				senderAccountId: sender,
				receiverAccountId: receiver,
				amountCents: 2500,
				externalRef: null,
			})
			expect(await balances()).toEqual({ sender: -2500, receiver: 0 })
		})

		it('is idempotent: a retry returns the same transfer and writes nothing', async () => {
			const key = randomUUID()
			const first = await initiate(2500, key)
			const entriesBefore = await db.$count(schema.journalEntries)

			const retry = await initiate(2500, key)

			expect(retry.created).toBe(false)
			expect(retry.transfer.id).toBe(first.transfer.id)
			expect(await db.$count(schema.journalEntries)).toBe(entriesBefore)
			expect(await balances()).toEqual({ sender: -2500, receiver: 0 })
		})

		it('records exactly one transfer under concurrent retries', async () => {
			const key = randomUUID()
			const results = await Promise.all(
				Array.from({ length: 6 }, () => initiate(1000, key)),
			)

			expect(new Set(results.map((r) => r.transfer.id)).size).toBe(1)
			expect(results.filter((r) => r.created)).toHaveLength(1)
			expect(await balances()).toEqual({ sender: -1000, receiver: 0 })
		})

		it('rejects reusing a key for a different transfer', async () => {
			const key = randomUUID()
			await initiate(2500, key)
			await expect(initiate(9999, key)).rejects.toThrow(
				'already used for a different transfer',
			)
		})

		it.each([0, -5, 10.5])('rejects an amount of %p cents', async (amount) => {
			await expect(initiate(amount)).rejects.toThrow(LedgerError)
		})
	})

	describe('transitions and their postings', () => {
		it('settles: clearing -> receiver, as a child entry', async () => {
			const { transfer } = await initiate(2500)
			await submit(transfer.id)

			const settled = await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'settled',
				reason: 'transfer_completed webhook',
			})

			expect(settled.transfer.status).toBe('settled')
			expect(await balances()).toEqual({ sender: -2500, receiver: 2500 })

			const [child] = await db
				.select()
				.from(schema.journalEntries)
				.where(eq(schema.journalEntries.id, settled.entryId!))
			expect(child).toMatchObject({
				parentEntryId: transfer.id,
				status: null,
				idempotencyKey: null,
			})
		})

		it('records the Dwolla reference on submission and finds the transfer by it', async () => {
			const { transfer } = await initiate()
			const submitted = await submit(transfer.id)

			expect(submitted.transfer.status).toBe('pending_clearing')
			expect(submitted.entryId).toBeUndefined() // no money moves
			expect(
				(await getTransferByExternalRef(db, submitted.transfer.externalRef!))
					?.id,
			).toBe(transfer.id)
		})

		it('return before settlement: clearing -> sender, no exception', async () => {
			const { transfer } = await initiate(2500)
			await submit(transfer.id)

			const returned = await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'returned',
				reason: 'R01 insufficient funds',
			})

			expect(returned.transfer.status).toBe('returned')
			expect(returned.exceptionId).toBeUndefined()
			expect(await balances()).toEqual({ sender: 0, receiver: 0 })
		})

		it('return after settlement: receiver -> sender, and opens a reconciliation exception', async () => {
			const { transfer } = await initiate(2500)
			await submit(transfer.id)
			await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'settled',
				reason: 'transfer_completed webhook',
			})

			const returned = await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'returned',
				reason: 'R10 late return',
			})

			expect(returned.transfer.status).toBe('returned')
			expect(await balances()).toEqual({ sender: 0, receiver: 0 })
			const [exception] = await db
				.select()
				.from(schema.reconciliationExceptions)
				.where(eq(schema.reconciliationExceptions.id, returned.exceptionId!))
			expect(exception).toMatchObject({
				kind: 'late_return',
				journalEntryId: transfer.id,
				resolvedAt: null,
			})
		})

		it.each([
			['initiated', false],
			['pending_clearing', true],
		] as const)(
			'failure from %s: clearing -> sender',
			async (_from, submitFirst) => {
				const { transfer } = await initiate(2500)
				if (submitFirst) await submit(transfer.id)

				const failed = await transitionTransfer(db, {
					transferId: transfer.id,
					to: 'failed',
					reason: 'Dwolla rejected the transfer',
				})

				expect(failed.transfer.status).toBe('failed')
				expect(await balances()).toEqual({ sender: 0, receiver: 0 })
			},
		)

		it('treats a repeated transition (duplicate webhook) as a no-op', async () => {
			const { transfer } = await initiate(2500)
			await submit(transfer.id)
			await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'settled',
				reason: 'webhook',
			})

			const again = await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'settled',
				reason: 'webhook redelivered',
			})

			expect(again.changed).toBe(false)
			expect(await balances()).toEqual({ sender: -2500, receiver: 2500 })
		})

		it('applies concurrent duplicate deliveries exactly once', async () => {
			const { transfer } = await initiate(2500)
			await submit(transfer.id)

			const results = await Promise.all(
				Array.from({ length: 5 }, () =>
					transitionTransfer(db, {
						transferId: transfer.id,
						to: 'settled',
						reason: 'webhook',
					}),
				),
			)

			expect(results.filter((r) => r.changed)).toHaveLength(1)
			expect(await balances()).toEqual({ sender: -2500, receiver: 2500 })
		})

		it.each([
			['settled', 'failed'],
			['returned', 'settled'],
			['initiated', 'settled'],
			['initiated', 'returned'],
		] as const)('rejects %s -> %s and writes nothing', async (from, to) => {
			const { transfer } = await initiate(2500)
			if (from !== 'initiated') await submit(transfer.id)
			if (from === 'settled' || from === 'returned') {
				await transitionTransfer(db, {
					transferId: transfer.id,
					to: from,
					reason: 'setup',
				})
			}
			const entriesBefore = await db.$count(schema.journalEntries)
			const before = await balances()

			await expect(
				transitionTransfer(db, { transferId: transfer.id, to, reason: 'x' }),
			).rejects.toThrow(`can't move from ${from} to ${to}`)
			expect(await db.$count(schema.journalEntries)).toBe(entriesBefore)
			expect(await balances()).toEqual(before)
		})

		it('keeps the clearing balance equal to the sum of in-flight transfers', async () => {
			const settled = (await initiate(100)).transfer
			const pending = (await initiate(250)).transfer
			const initiatedOnly = (await initiate(400)).transfer
			await submit(settled.id)
			await submit(pending.id)
			await transitionTransfer(db, {
				transferId: settled.id,
				to: 'settled',
				reason: 'webhook',
			})

			const { rows } = await db.execute<{ in_flight: string }>(sql`
				select coalesce(sum(p.amount_cents), 0) as in_flight
				from journal_entries e join postings p on p.journal_entry_id = e.id
				where e.status in ('initiated', 'pending_clearing') and p.amount_cents > 0`)
			expect(Number(rows[0].in_flight)).toBe(
				await getAccountBalanceCents(db, initiatedOnly.clearingAccountId),
			)
		})
	})

	describe('rules are data, enforced by Postgres', () => {
		it('the allowed transitions are rows, and every row has a posting rule', async () => {
			const rows = await db.select().from(schema.transferStatusTransitions)
			const keys = rows.map((r) => `${r.fromStatus}->${r.toStatus}`).sort()

			expect(keys).toEqual([
				'initiated->failed',
				'initiated->pending_clearing',
				'pending_clearing->failed',
				'pending_clearing->returned',
				'pending_clearing->settled',
				'settled->returned',
			])
			expect(Object.keys(TRANSITION_POSTINGS).sort()).toEqual(keys)
		})

		it('a disallowed pair is rejected by the database, not just the app', async () => {
			const { transfer } = await initiate()
			await expect(
				db.insert(schema.journalEntryTransitions).values({
					journalEntryId: transfer.id,
					fromStatus: 'initiated',
					toStatus: 'settled',
					reason: 'bypassing the app',
				}),
			).rejects.toMatchObject({ cause: { code: '23503' } })
		})

		it('a transition row from the wrong current status is rejected', async () => {
			const { transfer } = await initiate()
			await expect(
				db.insert(schema.journalEntryTransitions).values({
					journalEntryId: transfer.id,
					fromStatus: 'pending_clearing',
					toStatus: 'settled',
					reason: 'stale',
				}),
			).rejects.toMatchObject({ cause: { code: '23514' } })
		})

		it('rejects changing status directly instead of through a transition', async () => {
			const { transfer } = await initiate()
			await expect(
				db.execute(
					sql`update journal_entries set status = 'pending_clearing' where id = ${transfer.id}`,
				),
			).rejects.toMatchObject({ cause: { code: '23001' } })
		})

		it('rejects a transfer that starts in any status but initiated', async () => {
			await expect(
				db.execute(sql`
					insert into journal_entries (description, status, idempotency_key, receiver_account_id)
					values ('x', 'settled', ${randomUUID()}, ${receiver})`),
			).rejects.toMatchObject({ cause: { code: '23514' } })
		})

		it('rejects lifecycle fields on a child entry, and grandchildren', async () => {
			const { transfer } = await initiate()
			await submit(transfer.id)
			const settled = await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'settled',
				reason: 'webhook',
			})

			await expect(
				db.execute(sql`
					insert into journal_entries (description, status, idempotency_key, receiver_account_id, parent_entry_id)
					values ('x', 'initiated', ${randomUUID()}, ${receiver}, ${transfer.id})`),
			).rejects.toMatchObject({ cause: { code: '23514' } })
			await expect(
				db.execute(sql`
					insert into journal_entries (description, parent_entry_id)
					values ('grandchild', ${settled.entryId!})`),
			).rejects.toMatchObject({ cause: { code: '23514' } })
		})

		it('rejects changing a transfer’s identity fields or Dwolla reference', async () => {
			const { transfer } = await initiate()
			const submitted = await submit(transfer.id)

			for (const assignment of [
				sql`idempotency_key = 'other'`,
				sql`receiver_account_id = ${sender}`,
				sql`external_ref = 'https://elsewhere'`,
			]) {
				await expect(
					db.execute(
						sql`update journal_entries set ${assignment} where id = ${submitted.transfer.id}`,
					),
				).rejects.toMatchObject({ cause: { code: '23001' } })
			}
		})

		it('keeps the transition history and exceptions undeletable', async () => {
			const { transfer } = await initiate()
			await submit(transfer.id)
			await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'settled',
				reason: 'webhook',
			})
			const { exceptionId } = await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'returned',
				reason: 'late return',
			})

			for (const statement of [
				sql`delete from journal_entry_transitions where journal_entry_id = ${transfer.id}`,
				sql`truncate journal_entry_transitions`,
				sql`update journal_entry_transitions set reason = 'edited' where journal_entry_id = ${transfer.id}`,
				sql`delete from reconciliation_exceptions where id = ${exceptionId!}`,
				sql`truncate reconciliation_exceptions`,
			]) {
				await expect(db.execute(statement)).rejects.toMatchObject({
					cause: { code: '23001' },
				})
			}
			// Exceptions are resolved, not deleted.
			await expect(
				db.execute(
					sql`update reconciliation_exceptions set resolved_at = now() where id = ${exceptionId!}`,
				),
			).resolves.toBeDefined()
		})

		it('records every status change in the audit trail, in order', async () => {
			const { transfer } = await initiate()
			await submit(transfer.id)
			await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'settled',
				reason: 'webhook',
			})

			const history = await db
				.select()
				.from(schema.journalEntryTransitions)
				.where(eq(schema.journalEntryTransitions.journalEntryId, transfer.id))
				.orderBy(schema.journalEntryTransitions.createdAt)
			expect(history.map((h) => [h.fromStatus, h.toStatus, h.reason])).toEqual([
				['initiated', 'pending_clearing', 'Dwolla accepted the transfer'],
				['pending_clearing', 'settled', 'webhook'],
			])
		})
	})

	it('uses one shared clearing account', async () => {
		const a = (await initiate()).transfer
		const b = (await initiate()).transfer
		expect(a.clearingAccountId).toBe(b.clearingAccountId)
		const [account] = await db
			.select()
			.from(schema.accounts)
			.where(eq(schema.accounts.id, a.clearingAccountId))
		expect(account.code).toBe(CLEARING_ACCOUNT.code)
	})
})
