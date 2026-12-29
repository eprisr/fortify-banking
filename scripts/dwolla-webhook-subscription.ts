/**
 * Manages the Dwolla webhook subscription (ADR-017). Run once per Dwolla
 * environment after the webhook route is deployed.
 *
 *   List existing subscriptions:
 *     npm run dwolla:webhooks
 *   Create one (needs DWOLLA_WEBHOOK_SECRET, the same value Vercel has):
 *     npm run dwolla:webhooks -- create https://<your-domain>/api/webhooks/dwolla
 *   Delete one:
 *     npm run dwolla:webhooks -- delete <subscription URL from the list>
 *
 * Reads .env.local like `next dev`. To use other values, pass a file:
 *   npx tsx --env-file=<file> scripts/dwolla-webhook-subscription.ts [command]
 *
 * Dwolla sends every event to every subscription (no filtering), allows up
 * to 10 subscriptions in sandbox and 5 in production, and requires a public
 * HTTPS URL, so localhost can't receive webhooks.
 */
import { loadEnvConfig } from '@next/env'
// dev = true: local-dev env files only; values already set (e.g. from
// --env-file) still take precedence.
loadEnvConfig(process.cwd(), true)

async function main() {
	// Imported after the env is loaded: the client reads its config on import.
	const { dwollaClient } = await import('../lib/server/dwolla/client')
	const [command = 'list', arg] = process.argv.slice(2)

	if (command === 'list') {
		const res = await dwollaClient.get('webhook-subscriptions')
		const subs = res.body._embedded?.['webhook-subscriptions'] ?? []
		if (subs.length === 0) console.log('No webhook subscriptions.')
		for (const s of subs) {
			console.log(
				`${s._links.self.href}\n  url: ${s.url}\n  paused: ${s.paused}\n  created: ${s.created}`,
			)
		}
		return
	}

	if (command === 'create') {
		const secret = process.env.DWOLLA_WEBHOOK_SECRET
		if (!secret) throw new Error('Set DWOLLA_WEBHOOK_SECRET first')
		if (!arg?.startsWith('https://') || !arg.endsWith('/api/webhooks/dwolla')) {
			throw new Error(
				'Pass the public HTTPS URL ending in /api/webhooks/dwolla',
			)
		}
		const res = await dwollaClient.post('webhook-subscriptions', {
			url: arg,
			secret,
		})
		console.log(`Created: ${res.headers.get('location')}`)
		return
	}

	if (command === 'delete') {
		if (!arg?.includes('/webhook-subscriptions/')) {
			throw new Error('Pass a subscription URL from `list`')
		}
		await dwollaClient.delete(arg)
		console.log(`Deleted: ${arg}`)
		return
	}

	throw new Error(`Unknown command: ${command} (use list, create or delete)`)
}

main().catch((error) => {
	console.error(error?.body ?? error)
	process.exit(1)
})
