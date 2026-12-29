/**
 * QStash: the queue between Dwolla's webhook and the code that applies it
 * (ADR-017). The webhook endpoint stays thin and answers Dwolla within its
 * 10-second limit; QStash delivers the event to the processing route and
 * retries with backoff if processing fails.
 *
 * Clients are created on first use, so importing this module (for example
 * during `next build`) never needs the QStash variables.
 */
import { Client, Receiver } from '@upstash/qstash'
import { siteUrl } from '../utils'

export const DWOLLA_EVENT_QUEUE_PATH = '/api/queue/dwolla-event'

/** The public URL QStash delivers Dwolla events to. */
export const dwollaEventQueueUrl = () => siteUrl(DWOLLA_EVENT_QUEUE_PATH)

let client: Client | undefined
let receiver: Receiver | undefined

const required = (name: string) => {
	const value = process.env[name]
	if (!value) throw new Error(`${name} is not set (QStash, ADR-017)`)
	return value
}

export function getQstashClient(): Client {
	client ??= new Client({
		token: required('QSTASH_TOKEN'),
		baseUrl: process.env.QSTASH_URL,
	})
	return client
}

export function getQstashReceiver(): Receiver {
	receiver ??= new Receiver({
		currentSigningKey: required('QSTASH_CURRENT_SIGNING_KEY'),
		nextSigningKey: required('QSTASH_NEXT_SIGNING_KEY'),
		// Never accept the local dev server's keys outside local development.
		devMode: process.env.NODE_ENV !== 'production' && process.env.QSTASH_DEV === 'true',
	})
	return receiver
}
