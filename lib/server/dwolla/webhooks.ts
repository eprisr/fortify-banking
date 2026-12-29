/**
 * Dwolla webhooks (ADR-017): signature checks, event parsing, and turning a
 * transfer's chain of legs into a ledger outcome.
 *
 * From Dwolla's docs (developers.dwolla.com, read 2026-12-29):
 * - Each webhook is signed: X-Request-Signature-SHA-256 is the hex HMAC-SHA256
 *   of the raw request body, keyed with the subscription's secret.
 * - Webhooks can arrive more than once and out of order; deduplicate by
 *   event id. A webhook can also arrive before the API shows the new status.
 * - A bank-to-bank transfer is a chain of legs (sender bank -> sender balance
 *   -> receiver balance -> receiver bank), each its own transfer with its own
 *   id and events, linked by `funding-transfer` / `funded-transfer`.
 * - Transfer statuses: pending, processed, cancelled, failed. `failed` means
 *   an ACH return.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { TransferStatus } from '../ledger/schema'
import { dwollaClient } from './client'

export const DWOLLA_SIGNATURE_HEADER = 'x-request-signature-sha-256'

/** Constant-time check of Dwolla's signature over the raw body. */
export function verifyDwollaSignature(
	rawBody: string,
	signature: string | null,
	secret: string,
): boolean {
	if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false
	const expected = createHmac('sha256', secret).update(rawBody).digest()
	return timingSafeEqual(expected, Buffer.from(signature, 'hex'))
}

export const dwollaEventSchema = z.object({
	id: z.string().min(1),
	topic: z.string().min(1),
	resourceId: z.string().optional(),
	correlationId: z.string().optional(),
	_links: z.object({
		resource: z.object({ href: z.url() }),
	}),
})
export type DwollaEvent = z.infer<typeof dwollaEventSchema>

/**
 * The transfer topics this pipeline acts on, and the status the event's own
 * leg should show once the API has caught up with the webhook.
 */
export const TRANSFER_TOPICS: Record<string, DwollaTransferStatus | null> = {
	customer_transfer_created: null,
	customer_transfer_completed: 'processed',
	customer_transfer_failed: 'failed',
	customer_transfer_cancelled: 'cancelled',
	customer_bank_transfer_created: null,
	customer_bank_transfer_completed: 'processed',
	customer_bank_transfer_failed: 'failed',
	customer_bank_transfer_cancelled: 'cancelled',
}

export type DwollaTransferStatus = 'pending' | 'processed' | 'cancelled' | 'failed'

export type TransferLeg = {
	url: string
	status: DwollaTransferStatus
	correlationId?: string
}

type DwollaTransferResource = {
	status: DwollaTransferStatus
	correlationId?: string
	_links?: Record<string, { href: string } | undefined>
}

const MAX_LEGS = 10

async function fetchLeg(url: string): Promise<{
	leg: TransferLeg
	fundingUrl?: string
	fundedUrl?: string
}> {
	const res = await dwollaClient.get(url)
	const body = res.body as DwollaTransferResource
	return {
		leg: { url, status: body.status, correlationId: body.correlationId },
		fundingUrl: body._links?.['funding-transfer']?.href,
		fundedUrl: body._links?.['funded-transfer']?.href,
	}
}

/**
 * Fetches every leg of the transfer chain that `legUrl` belongs to, in order
 * from the first leg to the last, by walking `funding-transfer` back to the
 * start and `funded-transfer` forward to the end. Always reads current state
 * from the API rather than trusting the webhook, so out-of-order delivery
 * can't move a transfer backwards.
 */
export async function resolveTransferChain(
	legUrl: string,
): Promise<TransferLeg[]> {
	let current = await fetchLeg(legUrl)
	for (let steps = 0; current.fundingUrl; steps++) {
		if (steps >= MAX_LEGS) throw new Error('Transfer chain too long')
		current = await fetchLeg(current.fundingUrl)
	}

	const legs = [current.leg]
	while (current.fundedUrl) {
		current = await fetchLeg(current.fundedUrl)
		legs.push(current.leg)
		if (legs.length > MAX_LEGS) throw new Error('Transfer chain too long')
	}
	return legs
}

/**
 * The ledger state a chain of legs implies, or null if it's still in flight:
 * - any leg cancelled          -> failed (it never completed)
 * - any leg failed (ACH return) -> returned
 * - every leg processed        -> settled (the last leg reached the receiver)
 */
export function outcomeForChain(legs: TransferLeg[]): TransferStatus | null {
	if (legs.some((l) => l.status === 'cancelled')) return 'failed'
	if (legs.some((l) => l.status === 'failed')) return 'returned'
	if (legs.length > 0 && legs.every((l) => l.status === 'processed')) {
		return 'settled'
	}
	return null
}
