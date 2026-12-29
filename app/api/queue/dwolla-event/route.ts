/**
 * Applies a queued Dwolla event to the shadow ledger (ADR-017). Only QStash
 * may call this: every request must carry a valid QStash signature for this
 * exact URL.
 *
 * A non-2xx response makes QStash retry with backoff, which is how events
 * that arrive before Dwolla's API has caught up get applied later.
 */
import { NextResponse } from 'next/server'
import { getLedgerDb } from '@/lib/server/ledger/db'
import { dwollaEventQueueUrl, getQstashReceiver } from '@/lib/server/qstash'
import { dwollaEventSchema } from '@/lib/server/dwolla/webhooks'
import {
	processDwollaEvent,
	RetryableEventError,
} from '@/lib/server/dwolla/process-event'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
	const rawBody = await request.text()
	const signature = request.headers.get('upstash-signature')

	try {
		if (!signature) throw new Error('Missing signature')
		await getQstashReceiver().verify({
			signature,
			body: rawBody,
			url: dwollaEventQueueUrl(),
		})
	} catch {
		return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
	}

	const parsed = dwollaEventSchema.safeParse(JSON.parse(rawBody))
	if (!parsed.success) {
		// The webhook route only queues events it parsed, so this shouldn't
		// happen; retrying won't fix it.
		console.error('Unparseable queued Dwolla event')
		return NextResponse.json({ processed: false })
	}

	try {
		const outcome = await processDwollaEvent(getLedgerDb(), parsed.data)
		return NextResponse.json({ processed: true, outcome })
	} catch (error) {
		const retryable = error instanceof RetryableEventError
		console.error(
			retryable ? 'Dwolla event not ready, will retry' : 'Dwolla event failed',
			parsed.data.id,
			error,
		)
		return NextResponse.json({ processed: false }, { status: retryable ? 503 : 500 })
	}
}
