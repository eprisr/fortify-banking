'use server'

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

const dwollaClient = new Client({
	environment: getEnvironment(),
	key: process.env.DWOLLA_KEY as string,
	secret: process.env.DWOLLA_SECRET as string,
})

export const createFundingSource = async (
	options: CreateFundingSourceOptions,
) => {
	try {
		return await dwollaClient
			.post(`customers/${options.customerId}/funding-sources`, {
				name: options.fundingSourceName,
				plaidToken: options.plaidToken,
			})
			.then((res) => res.headers.get('location'))
	} catch (err) {
		console.error('Creating a Funding Source Failed: ', err)
	}
}

export const createOnDemandAuthorization = async () => {
	try {
		const onDemandAuthorization = await dwollaClient.post(
			'on-demand-authorizations',
		)
		const authLink = onDemandAuthorization.body._links
		return authLink
	} catch (err) {
		console.error('Creating an On Demand Authorization Failed: ', err)
	}
}

export const createDwollaCustomer = async (
	newCustomer: NewDwollaCustomerParams,
) => {
	try {
		return await dwollaClient
			.post('customers', newCustomer)
			.then((res) => res.headers.get('location'))
	} catch (err) {
		console.error('Creating a Dwolla Customer Failed: ', err)
	}
}

// Dwolla enforces a unique email per customer, and has no delete endpoint —
// deactivating is as close to a rollback as the API allows. Without this, a
// signup that creates a Dwolla customer but fails a later step (e.g. the
// Appwrite DB row) leaves an orphaned customer that permanently blocks any
// future signup attempt with that same email.
export const deactivateDwollaCustomer = async (customerUrl: string) => {
	try {
		await dwollaClient.post(customerUrl, { status: 'deactivated' })
	} catch (err) {
		console.error('Deactivating a Dwolla Customer Failed: ', err)
	}
}

export const updateDwollaCustomer = async ({
	customerUrl,
	...fields
}: UpdateDwollaCustomerParams) => {
	const res = await dwollaClient.post(customerUrl, {
		...fields,
		type: 'personal',
	})
	return res.body as { status: DwollaCustomerStatus } & Record<string, unknown>
}

export const getDwollaCustomer = async (customerUrl: string) => {
	try {
		return await dwollaClient
			.get(customerUrl)
			.then(
				(res) =>
					res.body as { status: DwollaCustomerStatus } & Record<
						string,
						unknown
					>,
			)
	} catch (err) {
		console.error('Getting Dwolla Customer Failed: ', err)
	}
}

/**
 * Creates a Dwolla transfer. With idempotencyKey, a retry of the same key
 * within Dwolla's 24-hour window returns the original transfer instead of
 * creating a second one (ADR-017).
 *
 * The result says whether a failure is definitive. A 4xx (other than 408,
 * 409 or 429) means Dwolla rejected the request and no transfer exists. A
 * network error or 5xx is not definitive: the transfer may have been created,
 * so the caller must not treat it as failed and should retry with the same
 * key instead.
 */
export const createTransfer = async ({
	sourceFundingSourceUrl,
	destinationFundingSourceUrl,
	amount,
	idempotencyKey,
}: TransferParams): Promise<CreateTransferResult> => {
	try {
		const requestBody = {
			_links: {
				source: {
					href: sourceFundingSourceUrl,
				},
				destination: {
					href: destinationFundingSourceUrl,
				},
			},
			amount: {
				currency: 'USD',
				value: amount,
			},
		}
		const res = await dwollaClient.post(
			'transfers',
			requestBody,
			idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
		)
		const location = res.headers.get('location')
		if (!location) {
			return { ok: false, definitive: false, error: 'No transfer location' }
		}
		return { ok: true, location }
	} catch (err: any) {
		console.error('Creating transfer failed: ', err, err?.body?._embedded)
		const status: number | undefined = err?.status
		const definitive =
			typeof status === 'number' &&
			status >= 400 &&
			status < 500 &&
			![408, 409, 429].includes(status)
		return {
			ok: false,
			definitive,
			error:
				err?.body?._embedded?.errors?.[0]?.message ??
				err?.body?.message ??
				'Failed to create transfer',
		}
	}
}

export const addFundingSource = async ({
	dwollaCustomerId,
	processorToken,
	bankName,
}: AddFundingSourceParams) => {
	try {
		const dwollaAuthLinks = await createOnDemandAuthorization()

		if (!dwollaAuthLinks) {
			throw new Error(
				'Failed to add funds: could not obtain an on-demand authorization',
			)
		}

		const fundingSourceOptions = {
			customerId: dwollaCustomerId,
			fundingSourceName: bankName,
			plaidToken: processorToken,
			_links: dwollaAuthLinks,
		}
		return await createFundingSource(fundingSourceOptions)
	} catch (err: any) {
		console.error('Failed to add funds: ', err, err.body?._embedded)
	}
}

export const getCustomerFundingSource = async (customerId: string) => {
	try {
		return await dwollaClient
			.get(`customers/${customerId}/funding-sources`)
			.then((res) => res.body._embedded['funding-sources'][0].name)
	} catch (err) {
		console.error('Getting a Funding Source Failed: ', err)
	}
}

export const getMasterFundingSource = async (masterId: string) => {
	try {
		return await dwollaClient
			.get(`accounts/${masterId}/funding-sources?removed=false`)
			.then((res) => res.body._embedded['funding-sources'][0].name)
	} catch (err) {
		console.error('Getting a Funding Source Failed: ', err)
	}
}
