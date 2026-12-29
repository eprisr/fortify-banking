import { Client } from 'dwolla-v2'

const getEnvironment = (): 'production' | 'sandbox' => {
	const environment = process.env.DWOLLA_ENV as string

	switch (environment) {
		case 'sandbox':
			return 'sandbox'
		case 'production':
			return 'production'
		default:
			throw new Error(
				'Dwolla environment should either be set to `sandbox` or `production`',
			)
	}
}

/**
 * The one Dwolla API client, shared by the server actions and the webhook
 * pipeline. Server-only: it holds the Dwolla key and secret.
 */
export const dwollaClient = new Client({
	environment: getEnvironment(),
	key: process.env.DWOLLA_KEY as string,
	secret: process.env.DWOLLA_SECRET as string,
})
