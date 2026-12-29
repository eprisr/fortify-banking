/**
 * @jest-environment node
 *
 * The two webhook routes (ADR-017): Dwolla's endpoint and the QStash queue
 * endpoint. QStash and the processor are mocked; their logic is tested in
 * __tests__/dwolla-webhooks.test.ts and __tests__/ledger/dwolla-events.test.ts.
 */
import { createHmac } from 'node:crypto'

const publishJSON = jest.fn()
const verify = jest.fn()
jest.mock('@/lib/server/qstash', () => ({
	getQstashClient: () => ({ publishJSON }),
	getQstashReceiver: () => ({ verify }),
	dwollaEventQueueUrl: () => 'https://fortify.example/api/queue/dwolla-event',
}))
jest.mock('@/lib/server/ledger/db', () => ({ getLedgerDb: () => ({}) }))
jest.mock('@/lib/server/dwolla/process-event', () => {
	class RetryableEventError extends Error {}
	return { processDwollaEvent: jest.fn(), RetryableEventError }
})

import { POST as dwollaWebhook } from '@/app/api/webhooks/dwolla/route'
import { POST as queueHandler } from '@/app/api/queue/dwolla-event/route'
import {
	processDwollaEvent,
	RetryableEventError,
} from '@/lib/server/dwolla/process-event'

const SECRET = 'test-webhook-secret'
const event = {
	id: 'evt-123',
	topic: 'customer_bank_transfer_completed',
	_links: {
		resource: { href: 'https://api-sandbox.dwolla.com/transfers/leg-3' },
	},
}

const dwollaRequest = (body: string, signature?: string) =>
	new Request('https://fortify.example/api/webhooks/dwolla', {
		method: 'POST',
		body,
		headers: signature
			? { 'X-Request-Signature-SHA-256': signature, 'X-Dwolla-Topic': event.topic }
			: {},
	})
const sign = (body: string) =>
	createHmac('sha256', SECRET).update(body).digest('hex')

describe('POST /api/webhooks/dwolla', () => {
	beforeEach(() => {
		process.env.DWOLLA_WEBHOOK_SECRET = SECRET
		publishJSON.mockReset().mockResolvedValue({ messageId: 'msg-1' })
	})
	afterAll(() => {
		delete process.env.DWOLLA_WEBHOOK_SECRET
	})

	it('queues a correctly signed event on QStash, deduplicated by event id', async () => {
		const body = JSON.stringify(event)
		const res = await dwollaWebhook(dwollaRequest(body, sign(body)))

		expect(res.status).toBe(200)
		expect(publishJSON).toHaveBeenCalledWith(
			expect.objectContaining({
				url: 'https://fortify.example/api/queue/dwolla-event',
				body: expect.objectContaining({ id: 'evt-123', topic: event.topic }),
				deduplicationId: 'evt-123',
			}),
		)
	})

	it.each([
		['no signature', undefined],
		['a wrong signature', 'ab'.repeat(32)],
	])('rejects a request with %s and queues nothing', async (_l, signature) => {
		const res = await dwollaWebhook(dwollaRequest(JSON.stringify(event), signature))

		expect(res.status).toBe(401)
		expect(publishJSON).not.toHaveBeenCalled()
	})

	it('returns 503 when QStash is unavailable, so Dwolla redelivers', async () => {
		publishJSON.mockRejectedValue(new Error('QStash down'))
		const body = JSON.stringify(event)

		const res = await dwollaWebhook(dwollaRequest(body, sign(body)))

		expect(res.status).toBe(503)
	})

	it('acknowledges a signed but unrecognized payload without queueing it', async () => {
		const body = JSON.stringify({ unexpected: true })

		const res = await dwollaWebhook(dwollaRequest(body, sign(body)))

		expect(res.status).toBe(200)
		expect(publishJSON).not.toHaveBeenCalled()
	})

	it('fails closed when the webhook secret is not configured', async () => {
		delete process.env.DWOLLA_WEBHOOK_SECRET
		const body = JSON.stringify(event)

		const res = await dwollaWebhook(dwollaRequest(body, sign(body)))

		expect(res.status).toBe(500)
		expect(publishJSON).not.toHaveBeenCalled()
	})
})

describe('POST /api/queue/dwolla-event', () => {
	const queueRequest = (signature = 'qstash-jwt') =>
		new Request('http://0.0.0.0:3000/api/queue/dwolla-event', {
			method: 'POST',
			body: JSON.stringify(event),
			headers: { 'Upstash-Signature': signature },
		})
	const mockProcess = processDwollaEvent as jest.Mock

	beforeEach(() => {
		verify.mockReset().mockResolvedValue(true)
		mockProcess.mockReset().mockResolvedValue('transitioned:pending_clearing->settled')
	})

	it('verifies the QStash signature against the published URL, not the request URL', async () => {
		await queueHandler(queueRequest())

		expect(verify).toHaveBeenCalledWith({
			signature: 'qstash-jwt',
			body: JSON.stringify(event),
			url: 'https://fortify.example/api/queue/dwolla-event',
		})
	})

	it('processes a verified event', async () => {
		const res = await queueHandler(queueRequest())

		expect(res.status).toBe(200)
		expect(mockProcess).toHaveBeenCalledWith({}, expect.objectContaining({ id: 'evt-123' }))
	})

	it('rejects a request QStash didn’t sign, without processing it', async () => {
		verify.mockRejectedValue(new Error('invalid signature'))

		const res = await queueHandler(queueRequest())

		expect(res.status).toBe(401)
		expect(mockProcess).not.toHaveBeenCalled()
	})

	it('returns 503 for a retryable event so QStash retries it', async () => {
		mockProcess.mockRejectedValue(new RetryableEventError('API lagging'))

		const res = await queueHandler(queueRequest())

		expect(res.status).toBe(503)
	})

	it('returns 500 for an unexpected error', async () => {
		mockProcess.mockRejectedValue(new Error('boom'))

		const res = await queueHandler(queueRequest())

		expect(res.status).toBe(500)
	})
})
