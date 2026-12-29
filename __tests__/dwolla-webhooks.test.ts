/**
 * @jest-environment node
 *
 * lib/server/dwolla/webhooks.ts: signature checks, the transfer chain walk,
 * and the chain -> ledger outcome rules (ADR-017).
 */
import '../test/msw/setup'
import { createHmac } from 'node:crypto'
import { DWOLLA_BASE } from '../test/msw/handlers/dwolla'
import { serveTransferChain } from '../test/dwolla-chain'
import {
	outcomeForChain,
	resolveTransferChain,
	type TransferLeg,
	verifyDwollaSignature,
} from '@/lib/server/dwolla/webhooks'

const SECRET = 'test-webhook-secret'
const sign = (body: string, secret = SECRET) =>
	createHmac('sha256', secret).update(body).digest('hex')

describe('verifyDwollaSignature', () => {
	const body = '{"id":"evt-1","topic":"customer_transfer_completed"}'

	it('accepts the HMAC-SHA256 of the raw body with the shared secret', () => {
		expect(verifyDwollaSignature(body, sign(body), SECRET)).toBe(true)
	})

	it('rejects a tampered body', () => {
		expect(
			verifyDwollaSignature(body.replace('evt-1', 'evt-2'), sign(body), SECRET),
		).toBe(false)
	})

	it('rejects a signature made with another secret', () => {
		expect(verifyDwollaSignature(body, sign(body, 'other'), SECRET)).toBe(false)
	})

	it('rejects a re-serialized body (the signature covers the exact bytes)', () => {
		const reformatted = JSON.stringify(JSON.parse(body), null, 2)
		expect(verifyDwollaSignature(reformatted, sign(body), SECRET)).toBe(false)
	})

	it.each([null, '', 'not-hex', 'ab'.repeat(31)])(
		'rejects a missing or malformed signature: %p',
		(signature) => {
			expect(verifyDwollaSignature(body, signature, SECRET)).toBe(false)
		},
	)
})

describe('resolveTransferChain', () => {
	it.each([0, 1, 3])(
		'returns every leg in order, starting from leg %i',
		async (start) => {
			const urls = serveTransferChain([
				'processed',
				'processed',
				'pending',
				'pending',
			])

			const legs = await resolveTransferChain(urls[start])

			expect(legs.map((l) => l.url)).toEqual(urls)
			expect(legs.map((l) => l.status)).toEqual([
				'processed',
				'processed',
				'pending',
				'pending',
			])
		},
	)

	it('returns a single leg for a transfer with no chain', async () => {
		const [url] = serveTransferChain(['pending'])
		expect(await resolveTransferChain(url)).toHaveLength(1)
	})

	it('carries the correlation id from each leg', async () => {
		const urls = serveTransferChain(['pending', 'pending'], {
			correlationId: 'key-1',
		})
		const legs = await resolveTransferChain(urls[1])
		expect(legs.every((l) => l.correlationId === 'key-1')).toBe(true)
	})

	it('throws when Dwolla returns an error', async () => {
		serveTransferChain(['pending'])
		await expect(
			resolveTransferChain(`${DWOLLA_BASE}/transfers/missing`),
		).rejects.toThrow()
	})
})

describe('outcomeForChain', () => {
	const legs = (...statuses: TransferLeg['status'][]) =>
		statuses.map((status, i) => ({ url: `u${i}`, status }))

	it.each([
		[['processed', 'processed', 'processed'], 'settled'],
		[['processed', 'processed', 'pending'], null],
		[['pending'], null],
		[['processed', 'failed', 'pending'], 'returned'],
		[['processed', 'processed', 'failed'], 'returned'],
		[['processed', 'cancelled'], 'failed'],
		[['failed', 'cancelled'], 'failed'],
	] as const)('%j -> %p', (statuses, expected) => {
		expect(outcomeForChain(legs(...statuses))).toBe(expected)
	})

	it('treats an empty chain as still in flight', () => {
		expect(outcomeForChain([])).toBeNull()
	})
})
