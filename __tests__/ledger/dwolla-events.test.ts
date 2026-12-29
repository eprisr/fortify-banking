/**
 * @jest-environment node
 *
 * processDwollaEvent (ADR-017): Dwolla webhook events applied to the real
 * shadow ledger in Postgres, with Dwolla's API mocked over MSW. Runs in its
 * own disposable database (see test/ledger-db.ts).
 */
import '../../test/msw/setup'
import { HttpResponse, http } from 'msw'
import { server } from '../../test/msw/server'
import { DWOLLA_BASE } from '../../test/msw/handlers/dwolla'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { LedgerDb } from '@/lib/server/ledger/db'
import {
	findOrCreateBankAccount,
	getAccountBalanceCents,
} from '@/lib/server/ledger/ledger'
import * as schema from '@/lib/server/ledger/schema'
import {
	getTransfer,
	initiateTransfer,
	transitionTransfer,
} from '@/lib/server/ledger/transfers'
import {
	processDwollaEvent,
	RetryableEventError,
} from '@/lib/server/dwolla/process-event'
import type { DwollaEvent } from '@/lib/server/dwolla/webhooks'
import { createLedgerTestDb, describeWithLedgerDb } from '../../test/ledger-db'
import { serveTransferChain } from '../../test/dwolla-chain'

describeWithLedgerDb('processDwollaEvent (Postgres)', () => {
	let db: LedgerDb
	let close: () => Promise<void>
	let sender: string
	let receiver: string
	let n = 0

	beforeAll(async () => {
		;({ db, close } = await createLedgerTestDb('dwolla_events'))
	})
	afterAll(async () => {
		await close?.()
	})
	beforeEach(async () => {
		n++
		sender = await findOrCreateBankAccount(db, {
			appwriteUserId: `user-s${n}`,
			appwriteBankId: `bank-s${n}`,
			name: 'Sender',
		})
		receiver = await findOrCreateBankAccount(db, {
			appwriteUserId: `user-r${n}`,
			appwriteBankId: `bank-r${n}`,
			name: 'Receiver',
		})
	})

	const balances = async () => ({
		sender: await getAccountBalanceCents(db, sender),
		receiver: await getAccountBalanceCents(db, receiver),
	})

	/**
	 * A transfer submitted to Dwolla, whose 4-leg chain Dwolla currently
	 * reports with `statuses`. `submitted: false` leaves it `initiated`, as if
	 * our write after Dwolla's response never finished.
	 */
	async function transferWithChain(
		statuses: string[],
		{ submitted = true }: { submitted?: boolean } = {},
	) {
		const key = randomUUID()
		const { transfer } = await initiateTransfer(db, {
			idempotencyKey: key,
			senderAccountId: sender,
			receiverAccountId: receiver,
			amountCents: 2500,
			description: 'Test transfer',
		})
		const urls = serveTransferChain(statuses, {
			prefix: `t${n}`,
			correlationId: key,
		})
		if (submitted) {
			await transitionTransfer(db, {
				transferId: transfer.id,
				to: 'pending_clearing',
				reason: 'Dwolla accepted the transfer',
				externalRef: urls[0],
			})
		}
		return { transferId: transfer.id, urls, key }
	}

	const event = (
		topic: string,
		resourceUrl: string,
		extra: Partial<DwollaEvent> = {},
	): DwollaEvent => ({
		id: randomUUID(),
		topic,
		_links: { resource: { href: resourceUrl } },
		...extra,
	})

	const status = async (id: string) => (await getTransfer(db, id))?.status

	it('settles when the last leg completes', async () => {
		const { transferId, urls } = await transferWithChain([
			'processed',
			'processed',
			'processed',
			'processed',
		])

		const outcome = await processDwollaEvent(
			db,
			event('customer_bank_transfer_completed', urls[3]),
		)

		expect(outcome).toBe('transitioned:pending_clearing->settled')
		expect(await status(transferId)).toBe('settled')
		expect(await balances()).toEqual({ sender: -2500, receiver: 2500 })
	})

	it('does nothing while later legs are still pending', async () => {
		const { transferId, urls } = await transferWithChain([
			'processed',
			'pending',
			'pending',
			'pending',
		])

		const outcome = await processDwollaEvent(
			db,
			event('customer_bank_transfer_completed', urls[0]),
		)

		expect(outcome).toBe('no_change')
		expect(await status(transferId)).toBe('pending_clearing')
	})

	it('records an ACH return (a failed leg) as returned, giving the sender the money back', async () => {
		const { urls } = await transferWithChain([
			'failed',
			'pending',
			'pending',
			'pending',
		])

		const outcome = await processDwollaEvent(
			db,
			event('customer_bank_transfer_failed', urls[0]),
		)

		expect(outcome).toBe('transitioned:pending_clearing->returned')
		expect(await balances()).toEqual({ sender: 0, receiver: 0 })
	})

	it('records a cancelled leg as failed', async () => {
		const { transferId, urls } = await transferWithChain([
			'cancelled',
			'pending',
		])

		await processDwollaEvent(db, event('customer_bank_transfer_cancelled', urls[0]))

		expect(await status(transferId)).toBe('failed')
		expect(await balances()).toEqual({ sender: 0, receiver: 0 })
	})

	it('a late return after settlement reverses the receiver and opens an exception', async () => {
		const { transferId, urls } = await transferWithChain([
			'processed',
			'processed',
			'processed',
			'processed',
		])
		await processDwollaEvent(db, event('customer_bank_transfer_completed', urls[3]))
		expect(await status(transferId)).toBe('settled')

		// Weeks later, Dwolla reports a return on the last leg.
		serveTransferChain(['processed', 'processed', 'processed', 'failed'], {
			prefix: `t${n}`,
		})
		const outcome = await processDwollaEvent(
			db,
			event('customer_bank_transfer_failed', urls[3]),
		)

		expect(outcome).toBe('transitioned:settled->returned')
		expect(await balances()).toEqual({ sender: 0, receiver: 0 })
		const exceptions = await db
			.select()
			.from(schema.reconciliationExceptions)
			.where(eq(schema.reconciliationExceptions.journalEntryId, transferId))
		expect(exceptions).toHaveLength(1)
		expect(exceptions[0].kind).toBe('late_return')
	})

	it('ignores a duplicate delivery of the same event', async () => {
		const { urls } = await transferWithChain([
			'processed',
			'processed',
			'processed',
			'processed',
		])
		const e = event('customer_bank_transfer_completed', urls[3])

		await processDwollaEvent(db, e)
		const entriesBefore = await db.$count(schema.journalEntries)
		const again = await processDwollaEvent(db, e)

		expect(again).toBe('duplicate')
		expect(await db.$count(schema.journalEntries)).toBe(entriesBefore)
		expect(await balances()).toEqual({ sender: -2500, receiver: 2500 })
	})

	it('reads current state, so an out-of-order "completed" after a return changes nothing', async () => {
		const { transferId, urls } = await transferWithChain([
			'processed',
			'failed',
			'pending',
			'pending',
		])
		await processDwollaEvent(db, event('customer_bank_transfer_failed', urls[1]))
		expect(await status(transferId)).toBe('returned')

		// The earlier leg's "completed" webhook arrives late.
		const outcome = await processDwollaEvent(
			db,
			event('customer_bank_transfer_completed', urls[0]),
		)

		expect(outcome).toBe('no_change')
		expect(await status(transferId)).toBe('returned')
	})

	it('asks for a retry when Dwolla’s API hasn’t caught up with the webhook yet', async () => {
		const { transferId, urls } = await transferWithChain([
			'processed',
			'processed',
			'processed',
			'pending', // the webhook says completed, the API doesn't yet
		])
		const e = event('customer_bank_transfer_completed', urls[3])

		await expect(processDwollaEvent(db, e)).rejects.toThrow(RetryableEventError)
		expect(await status(transferId)).toBe('pending_clearing')

		// Not recorded as processed, so the retry is applied once it's visible.
		serveTransferChain(['processed', 'processed', 'processed', 'processed'], {
			prefix: `t${n}`,
		})
		expect(await processDwollaEvent(db, e)).toBe(
			'transitioned:pending_clearing->settled',
		)
	})

	it('asks for a retry when Dwolla is unreachable', async () => {
		server.use(
			http.get(`${DWOLLA_BASE}/transfers/:id`, () => HttpResponse.error()),
		)
		await expect(
			processDwollaEvent(
				db,
				event('customer_bank_transfer_completed', `${DWOLLA_BASE}/transfers/x`),
			),
		).rejects.toThrow(RetryableEventError)
	})

	it('finishes a transfer whose submission write never completed, using the correlation id', async () => {
		const { transferId, urls } = await transferWithChain(
			['processed', 'processed', 'processed', 'processed'],
			{ submitted: false },
		)
		expect(await status(transferId)).toBe('initiated')

		const outcome = await processDwollaEvent(
			db,
			event('customer_bank_transfer_completed', urls[3]),
		)

		expect(outcome).toBe('transitioned:pending_clearing->settled')
		expect((await getTransfer(db, transferId))?.externalRef).toBe(urls[0])
		expect(await balances()).toEqual({ sender: -2500, receiver: 2500 })
	})

	it('records but ignores transfers that aren’t in the ledger', async () => {
		const urls = serveTransferChain(['processed'], { prefix: `other${n}` })
		const e = event('customer_transfer_completed', urls[0])

		expect(await processDwollaEvent(db, e)).toBe('not_our_transfer')
		expect(await processDwollaEvent(db, e)).toBe('duplicate')
	})

	it('records but ignores non-transfer topics without calling Dwolla', async () => {
		const outcome = await processDwollaEvent(
			db,
			event('customer_created', 'https://api-sandbox.dwolla.com/customers/c-1'),
		)
		expect(outcome).toBe('ignored_topic')
	})

	it('treats a "created" event as nothing to do', async () => {
		const { transferId, urls } = await transferWithChain(['pending', 'pending'])
		expect(
			await processDwollaEvent(db, event('customer_bank_transfer_created', urls[0])),
		).toBe('no_change')
		expect(await status(transferId)).toBe('pending_clearing')
	})
})
