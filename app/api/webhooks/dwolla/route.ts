/**
 * Dwolla's webhook endpoint (ADR-017). Deliberately thin: verify the
 * signature, hand the event to QStash, answer 200. The real work happens in
 * /api/queue/dwolla-event, which QStash calls and retries.
 *
 * Dwolla needs a 2xx within 10 seconds, retries failures, and pauses the
 * subscription after 400 consecutive ones, so this does as little as it can.
 */
import { NextResponse } from 'next/server'
import { getQstashClient, dwollaEventQueueUrl } from '@/lib/server/qstash'
import {
	DWOLLA_SIGNATURE_HEADER,
	dwollaEventSchema,
	verifyDwollaSignature,
} from '@/lib/server/dwolla/webhooks'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
	const secret = process.env.DWOLLA_WEBHOOK_SECRET
	if (!secret) {
		console.error('DWOLLA_WEBHOOK_SECRET is not set')
		return NextResponse.json({ error: 'Not configured' }, { status: 500 })
	}

	// The signature covers the exact bytes Dwolla sent: verify the raw body,
	// never a re-serialized copy.
	const rawBody = await request.text()
	const signature = request.headers.get(DWOLLA_SIGNATURE_HEADER)
	if (!verifyDwollaSignature(rawBody, signature, secret)) {
		return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
	}

	let parsed
	try {
		parsed = dwollaEventSchema.safeParse(JSON.parse(rawBody))
	} catch {
		parsed = null
	}
	if (!parsed?.success) {
		// Signed by Dwolla but not a shape we understand. A retry won't
		// change that, so acknowledge it rather than count toward a pause.
		console.error('Unrecognized Dwolla webhook payload')
		return NextResponse.json({ received: true })
	}
	const event = parsed.data

	try {
		await getQstashClient().publishJSON({
			url: dwollaEventQueueUrl(),
			body: event,
			// QStash drops a second publish of the same event id.
			deduplicationId: event.id,
			retries: 5,
		})
	} catch (error) {
		// Not queued: fail so Dwolla delivers it again.
		console.error('Failed to queue Dwolla event', event.id, error)
		return NextResponse.json({ error: 'Queue unavailable' }, { status: 503 })
	}

	return NextResponse.json({ received: true })
}
