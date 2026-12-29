/**
 * Applies one Dwolla webhook event to the shadow ledger (ADR-017). Called by
 * the QStash queue route, never directly by the webhook endpoint.
 *
 * Safe to run more than once for the same event, and in any order: it reads
 * the transfer's current state from Dwolla instead of trusting the event,
 * and every ledger transition is itself idempotent.
 */
import { eq } from 'drizzle-orm'
import type { LedgerDb } from '../ledger/db'
import { LedgerError } from '../ledger/ledger'
import { processedWebhookEvents } from '../ledger/schema'
import {
	getTransferByExternalRef,
	getTransferByIdempotencyKey,
	type Transfer,
	transitionTransfer,
} from '../ledger/transfers'
import {
	type DwollaEvent,
	outcomeForChain,
	resolveTransferChain,
	TRANSFER_TOPICS,
	type TransferLeg,
} from './webhooks'

/**
 * Thrown when the event can't be applied yet, so the queue should retry it:
 * Dwolla's API hasn't caught up with the webhook, or Dwolla was unreachable.
 */
export class RetryableEventError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'RetryableEventError'
	}
}

export type ProcessOutcome =
	| 'duplicate'
	| 'ignored_topic'
	| 'not_our_transfer'
	| 'no_change'
	| `transitioned:${string}`
	| `conflict:${string}`

export async function processDwollaEvent(
	db: LedgerDb,
	event: DwollaEvent,
): Promise<ProcessOutcome> {
	const [seen] = await db
		.select({ eventId: processedWebhookEvents.eventId })
		.from(processedWebhookEvents)
		.where(eq(processedWebhookEvents.eventId, event.id))
	if (seen) return 'duplicate'

	if (!(event.topic in TRANSFER_TOPICS)) {
		return record(db, event, 'ignored_topic')
	}

	let legs: TransferLeg[]
	try {
		legs = await resolveTransferChain(event._links.resource.href)
	} catch (error) {
		throw new RetryableEventError(
			`Couldn't read the transfer from Dwolla: ${(error as Error).message}`,
		)
	}

	const transfer = await findTransfer(db, event, legs)
	if (!transfer) return record(db, event, 'not_our_transfer')

	// Dwolla can deliver a webhook before its API shows the new status. If
	// the event's own leg doesn't show what the topic says yet, retry later.
	const expected = TRANSFER_TOPICS[event.topic]
	const ownLeg = legs.find((l) => l.url === event._links.resource.href)
	if (expected && ownLeg?.status !== expected) {
		throw new RetryableEventError(
			`Dwolla shows ${ownLeg?.status ?? 'no leg'} for a ${event.topic} event`,
		)
	}

	let current = transfer
	// Dwolla has the transfer but our submission write never finished (the
	// gap ADR-017 closes): record it as submitted before moving it on.
	if (current.status === 'initiated') {
		current = (
			await transitionTransfer(db, {
				transferId: current.id,
				to: 'pending_clearing',
				reason: `Dwolla ${event.topic} (event ${event.id}) shows the transfer exists`,
				externalRef: legs[0].url,
			})
		).transfer
	}

	const outcome = outcomeForChain(legs)
	if (!outcome || outcome === current.status) {
		return record(db, event, 'no_change')
	}

	try {
		const result = await transitionTransfer(db, {
			transferId: current.id,
			to: outcome,
			reason: `Dwolla ${event.topic} (event ${event.id})`,
		})
		return record(
			db,
			event,
			result.changed ? `transitioned:${current.status}->${outcome}` : 'no_change',
		)
	} catch (error) {
		// A transition the rules don't allow (e.g. returned -> settled) won't
		// become allowed by retrying. Record it for review instead.
		if (error instanceof LedgerError) {
			console.error('Dwolla event conflicts with ledger state', {
				eventId: event.id,
				transferId: current.id,
				from: current.status,
				to: outcome,
			})
			return record(db, event, `conflict:${current.status}->${outcome}`)
		}
		throw error
	}
}

/**
 * Finds the ledger transfer a chain belongs to: by the Dwolla URL recorded
 * at submission (any leg, since which leg POST /transfers returns isn't
 * documented), else by correlation id, which is the idempotency key. The
 * fallback catches a transfer whose submission write never finished.
 */
async function findTransfer(
	db: LedgerDb,
	event: DwollaEvent,
	legs: TransferLeg[],
): Promise<Transfer | null> {
	for (const leg of legs) {
		const found = await getTransferByExternalRef(db, leg.url)
		if (found) return found
	}
	const correlationIds = new Set(
		[event.correlationId, ...legs.map((l) => l.correlationId)].filter(
			(id): id is string => !!id,
		),
	)
	for (const id of correlationIds) {
		const found = await getTransferByIdempotencyKey(db, id)
		if (found) return found
	}
	return null
}

async function record(
	db: LedgerDb,
	event: DwollaEvent,
	outcome: ProcessOutcome,
): Promise<ProcessOutcome> {
	await db
		.insert(processedWebhookEvents)
		.values({ eventId: event.id, topic: event.topic, outcome })
		.onConflictDoNothing()
	return outcome
}
