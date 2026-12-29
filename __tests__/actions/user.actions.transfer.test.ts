/**
 * user.actions.ts — transferFunds only.
 *
 * transferFunds calls getBank/getBankByAccountId, which are defined in the
 * *same* module. jest.mock's partial-mock pattern
 * (`{ ...jest.requireActual(...), getBank: jest.fn() }`) can't intercept
 * that — same-module calls resolve to the local function binding at compile
 * time, not the exported object, so the mock is invisible to transferFunds
 * (verified empirically before writing this file). Instead this mocks one
 * level lower, at createAdminClient (@/lib/server/appwrite) — a genuine
 * cross-module import — so getBank/getBankByAccountId/decryptId/
 * transferFunds all run for real, against a fake Appwrite table. Only
 * createTransaction (transaction.actions.ts, a different module) and Dwolla
 * (via MSW) are stubbed at the edges.
 */
import '../../test/msw/setup'
import { HttpResponse, http } from 'msw'
import { server } from '../../test/msw/server'
import { DWOLLA_BASE } from '../../test/msw/handlers/dwolla'
import { encryptId } from '@/lib/server/encryption'
import { encryptBankRow } from '@/lib/server/bank-credentials'

jest.mock('next/headers', () => ({ cookies: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))

jest.mock('@/lib/server/appwrite', () => ({
	createAdminClient: jest.fn(),
	createSessionClient: jest.fn(),
}))

jest.mock('@/lib/actions/transaction.actions', () => ({
	createTransaction: jest.fn(),
}))

// The shadow ledger is mocked at its module boundary: its real behavior
// against Postgres is covered in __tests__/ledger/. These tests check how
// transferFunds drives it (ADR-017).
jest.mock('@/lib/server/ledger/db', () => ({ getLedgerDb: jest.fn(() => ({})) }))
jest.mock('@/lib/server/ledger/ledger', () => ({
	LedgerError: class LedgerError extends Error {},
	findOrCreateBankAccount: jest.fn(
		async (_db: unknown, { appwriteBankId }: { appwriteBankId: string }) =>
			`ledger-${appwriteBankId}`,
	),
}))
jest.mock('@/lib/server/ledger/transfers', () => ({
	initiateTransfer: jest.fn(),
	transitionTransfer: jest.fn(),
}))

// jest.setup.tsx globally jest.mocks this module (for the component test
// suite's benefit) — undo that here so the real transferFunds runs.
jest.unmock('@/lib/actions/user.actions')

import { cookies } from 'next/headers'
import { transferFunds } from '@/lib/actions/user.actions'
import { createAdminClient, createSessionClient } from '@/lib/server/appwrite'
import { createTransaction } from '@/lib/actions/transaction.actions'
import {
	initiateTransfer,
	transitionTransfer,
} from '@/lib/server/ledger/transfers'

const mockCookies = cookies as unknown as jest.Mock
const mockCreateAdminClient = createAdminClient as jest.Mock
const mockCreateSessionClient = createSessionClient as jest.Mock
const mockCreateTransaction = createTransaction as jest.Mock
const mockInitiateTransfer = initiateTransfer as jest.Mock
const mockTransitionTransfer = transitionTransfer as jest.Mock

const IDEMPOTENCY_KEY = '7c1f0a2e-4b5d-4e8f-9a1b-2c3d4e5f6a7b'

const ledgerTransfer = (status: string) => ({
	transfer: { id: 'ledger-transfer-1', status },
	created: status === 'initiated',
})

const senderBankRow = {
	$id: 'bank-sender-1',
	accountId: 'plaid-account-sender',
	bankId: 'item-sender',
	accessToken: 'access-sandbox-sender',
	fundingSourceUrl: `${DWOLLA_BASE}/funding-sources/sender-fs`,
	userId: 'user-sender',
	shareableId: 'irrelevant-here',
}

const receiverBankRow = {
	$id: 'bank-receiver-1',
	accountId: 'plaid-account-receiver',
	bankId: 'item-receiver',
	accessToken: 'access-sandbox-receiver',
	fundingSourceUrl: `${DWOLLA_BASE}/funding-sources/receiver-fs`,
	userId: 'user-receiver',
	shareableId: 'irrelevant-here',
}

// The caller's own session — by default this is the sender, since that's
// who's allowed to move money out of senderBankRow. Tests that want a
// mismatched caller (the ownership-check case) override $id/userId.
const loggedInUserRow = {
	$id: senderBankRow.userId,
	userId: senderBankRow.userId,
	email: 'jane@example.com',
	firstName: 'Jane',
	lastName: 'Doe',
	dwollaCustomerUrl: `${DWOLLA_BASE}/customers/customer-sender`,
	dwollaCustomerId: 'customer-sender',
}

function mockTable({
	sender = senderBankRow,
	receiver = receiverBankRow,
	loggedInUser = loggedInUserRow,
}: {
	sender?: typeof senderBankRow | null
	receiver?: typeof receiverBankRow | null
	loggedInUser?: typeof loggedInUserRow
} = {}) {
	const listRows = jest.fn(async ({ tableId, queries }: any) => {
		const query = String(queries?.[0] ?? '')
		if (tableId === process.env.APPWRITE_USER_COLLECTION_ID) {
			return { rows: [loggedInUser], total: 1 }
		}
		if (query.includes('"attribute":"$id"')) {
			return { rows: sender ? [sender] : [], total: sender ? 1 : 0 }
		}
		if (query.includes('"attribute":"accountId"')) {
			return { rows: receiver ? [receiver] : [], total: receiver ? 1 : 0 }
		}
		throw new Error(`Unexpected listRows call: ${tableId} ${query}`)
	})

	mockCookies.mockResolvedValue({ get: jest.fn().mockReturnValue(undefined) })
	mockCreateSessionClient.mockResolvedValue({
		account: {
			get: jest.fn().mockResolvedValue({
				$id: loggedInUser.$id,
				emailVerification: true,
				mfa: false,
			}),
		},
	})
	mockCreateAdminClient.mockResolvedValue({ table: { listRows } })
	return listRows
}

const validParams = () => ({
	idempotencyKey: IDEMPOTENCY_KEY,
	senderBankDocumentId: senderBankRow.$id,
	receiverShareableId: encryptId(receiverBankRow.accountId),
	amount: '25.00',
	recipientName: 'Jane Doe',
	recipientEmail: 'jane@example.com',
})

beforeEach(() => {
	mockCreateTransaction.mockResolvedValue({ $id: 'transaction-1' })
	mockInitiateTransfer.mockResolvedValue(ledgerTransfer('initiated'))
	mockTransitionTransfer.mockResolvedValue({ changed: true })
})

describe('transferFunds — happy path', () => {
	it('moves money via Dwolla and records the transaction', async () => {
		mockTable()

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: true, data: null })
		expect(mockCreateTransaction).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'Jane Doe',
				email: 'jane@example.com',
				amount: '25.00',
				senderId: 'user-sender',
				senderBankId: senderBankRow.$id,
				receiverId: 'user-receiver',
				receiverBankId: receiverBankRow.$id,
			}),
		)
	})

	it('accepts an optional note and forwards it to the transaction record', async () => {
		mockTable()

		const result = await transferFunds({ ...validParams(), note: 'Rent' })

		expect(result).toEqual({ success: true, data: null })
		expect(mockCreateTransaction).toHaveBeenCalledWith(
			expect.objectContaining({ note: 'Rent' }),
		)
	})

	it('completes with no note at all (note is genuinely optional)', async () => {
		mockTable()

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: true, data: null })
		expect(mockCreateTransaction).toHaveBeenCalledWith(
			expect.objectContaining({ note: undefined }),
		)
	})
})

describe('transferFunds — encrypted bank credentials (ADR-016)', () => {
	it('decrypts stored funding source URLs before sending them to Dwolla', async () => {
		mockTable({
			sender: encryptBankRow(senderBankRow),
			receiver: encryptBankRow(receiverBankRow),
		})
		let dwollaBody: any
		server.use(
			http.post(`${DWOLLA_BASE}/transfers`, async ({ request }) => {
				dwollaBody = await request.json()
				return new HttpResponse(null, {
					status: 201,
					headers: { Location: `${DWOLLA_BASE}/transfers/transfer-123` },
				})
			}),
		)

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: true, data: null })
		expect(dwollaBody._links.source.href).toBe(senderBankRow.fundingSourceUrl)
		expect(dwollaBody._links.destination.href).toBe(
			receiverBankRow.fundingSourceUrl,
		)
	})
})

describe('transferFunds — shadow ledger and idempotency (ADR-017)', () => {
	const captureDwolla = (
		respond: () => Response = () =>
			new HttpResponse(null, {
				status: 201,
				headers: { Location: `${DWOLLA_BASE}/transfers/transfer-123` },
			}),
	) => {
		const calls: { idempotencyKey: string | null }[] = []
		server.use(
			http.post(`${DWOLLA_BASE}/transfers`, ({ request }) => {
				calls.push({ idempotencyKey: request.headers.get('Idempotency-Key') })
				return respond()
			}),
		)
		return calls
	}

	it('records the transfer in the ledger before calling Dwolla, in cents, under the client key', async () => {
		mockTable()
		const order: string[] = []
		mockInitiateTransfer.mockImplementation(async () => {
			order.push('ledger')
			return ledgerTransfer('initiated')
		})
		server.use(
			http.post(`${DWOLLA_BASE}/transfers`, () => {
				order.push('dwolla')
				return new HttpResponse(null, {
					status: 201,
					headers: { Location: `${DWOLLA_BASE}/transfers/transfer-123` },
				})
			}),
		)

		await transferFunds(validParams())

		expect(order).toEqual(['ledger', 'dwolla'])
		expect(mockInitiateTransfer).toHaveBeenCalledWith(expect.anything(), {
			idempotencyKey: IDEMPOTENCY_KEY,
			senderAccountId: `ledger-${senderBankRow.$id}`,
			receiverAccountId: `ledger-${receiverBankRow.$id}`,
			amountCents: 2500,
			description: 'Transfer to Jane Doe',
		})
	})

	it('sends the same idempotency key to Dwolla and records the Dwolla reference', async () => {
		mockTable()
		const calls = captureDwolla()

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: true, data: null })
		expect(calls).toEqual([{ idempotencyKey: IDEMPOTENCY_KEY }])
		expect(mockTransitionTransfer).toHaveBeenCalledWith(expect.anything(), {
			transferId: 'ledger-transfer-1',
			to: 'pending_clearing',
			reason: 'Dwolla accepted the transfer',
			externalRef: `${DWOLLA_BASE}/transfers/transfer-123`,
		})
	})

	it.each(['pending_clearing', 'settled'])(
		'a retry of an already-%s transfer succeeds without calling Dwolla again',
		async (status) => {
			mockTable()
			mockInitiateTransfer.mockResolvedValue(ledgerTransfer(status))
			const calls = captureDwolla()

			const result = await transferFunds(validParams())

			expect(result).toEqual({ success: true, data: null })
			expect(calls).toHaveLength(0)
			expect(mockTransitionTransfer).not.toHaveBeenCalled()
			expect(mockCreateTransaction).not.toHaveBeenCalled()
		},
	)

	it.each(['failed', 'returned'])(
		'a retry of a %s transfer is refused without calling Dwolla',
		async (status) => {
			mockTable()
			mockInitiateTransfer.mockResolvedValue(ledgerTransfer(status))
			const calls = captureDwolla()

			const result = await transferFunds(validParams())

			expect(result.success).toBe(false)
			expect(calls).toHaveLength(0)
		},
	)

	it('a retry of a still-initiated transfer re-sends the same key, so Dwolla can return the original', async () => {
		mockTable()
		mockInitiateTransfer.mockResolvedValue({
			...ledgerTransfer('initiated'),
			created: false,
		})
		const calls = captureDwolla()

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: true, data: null })
		expect(calls).toEqual([{ idempotencyKey: IDEMPOTENCY_KEY }])
	})

	it('marks the transfer failed (reversing the ledger) when Dwolla definitively rejects it', async () => {
		mockTable()
		captureDwolla(() =>
			HttpResponse.json({ message: 'Invalid funding source' }, { status: 400 }),
		)

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: false, error: 'Failed to create transfer' })
		expect(mockTransitionTransfer).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ transferId: 'ledger-transfer-1', to: 'failed' }),
		)
		expect(mockCreateTransaction).not.toHaveBeenCalled()
	})

	it.each([500, 503, 429])(
		'leaves the transfer initiated when the Dwolla outcome is unknown (HTTP %i)',
		async (status) => {
			mockTable()
			captureDwolla(() => HttpResponse.json({ message: 'unavailable' }, { status }))

			const result = await transferFunds(validParams())

			expect(result.success).toBe(false)
			expect(result.success === false && result.error).toMatch(
				/won’t be charged twice/,
			)
			expect(mockTransitionTransfer).not.toHaveBeenCalled()
			expect(mockCreateTransaction).not.toHaveBeenCalled()
		},
	)

	it('leaves the transfer initiated when Dwolla is unreachable', async () => {
		mockTable()
		captureDwolla(() => HttpResponse.error())

		const result = await transferFunds(validParams())

		expect(result.success).toBe(false)
		expect(mockTransitionTransfer).not.toHaveBeenCalled()
	})

	it('writes the Appwrite transaction record only from the attempt that actually submitted', async () => {
		mockTable()
		captureDwolla()
		mockTransitionTransfer.mockResolvedValue({ changed: false })

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: true, data: null })
		expect(mockCreateTransaction).not.toHaveBeenCalled()
	})

	it.each([
		[
			'a ledger error',
			() => {
				const { LedgerError } = jest.requireMock('@/lib/server/ledger/ledger')
				return new LedgerError('Unknown ledger account(s): 3f2a-internal-id')
			},
		],
		[
			'a database error',
			() =>
				Object.assign(new Error('Failed query: insert into journal_entries'), {
					cause: Object.assign(new Error('duplicate key value violates unique constraint'), {
						code: '23505',
					}),
				}),
		],
		[
			'a connection error',
			() =>
				Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), {
					code: 'ECONNREFUSED',
				}),
		],
	])('never sends %s message to the browser (ADR-007)', async (_l, makeError) => {
		mockTable()
		mockInitiateTransfer.mockRejectedValue(makeError())

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: false, error: 'Failed to complete transfer' })
	})

	it.each([
		['missing', undefined],
		['not a UUID', 'retry-1'],
	])('rejects a %s idempotency key before touching anything', async (_l, key) => {
		const result = await transferFunds({
			...validParams(),
			idempotencyKey: key as unknown as string,
		})

		expect(result.success).toBe(false)
		expect(mockCreateAdminClient).not.toHaveBeenCalled()
		expect(mockInitiateTransfer).not.toHaveBeenCalled()
	})
})

describe('transferFunds — validation', () => {
	it('rejects an invalid amount before touching Dwolla or Appwrite', async () => {
		const result = await transferFunds({ ...validParams(), amount: '0.00' })

		expect(result.success).toBe(false)
		expect(mockCreateAdminClient).not.toHaveBeenCalled()
	})

	it('rejects an amount over the $1,000,000 cap', async () => {
		const result = await transferFunds({
			...validParams(),
			amount: '1000000.01',
		})

		expect(result.success).toBe(false)
	})
})

describe('transferFunds — lookup failures', () => {
	it('fails when the sender bank document does not exist', async () => {
		mockTable({ sender: null })

		const result = await transferFunds(validParams())

		expect(result.success).toBe(false)
		expect(mockCreateTransaction).not.toHaveBeenCalled()
	})

	it('fails when the receiver shareableId does not resolve to a bank', async () => {
		mockTable({ receiver: null })

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: false, error: 'Bank not found' })
		expect(mockCreateTransaction).not.toHaveBeenCalled()
	})
})

describe('transferFunds — downstream failures', () => {
	it('fails without recording a transaction when the Dwolla transfer itself fails', async () => {
		mockTable()
		server.use(
			http.post(`${DWOLLA_BASE}/transfers`, () =>
				HttpResponse.json({ message: 'insufficient funds' }, { status: 400 }),
			),
		)

		const result = await transferFunds(validParams())

		expect(result).toEqual({
			success: false,
			error: 'Failed to create transfer',
		})
		expect(mockCreateTransaction).not.toHaveBeenCalled()
	})

	it('reports failure when the Dwolla transfer succeeds but recording the transaction fails', async () => {
		mockTable()
		mockCreateTransaction.mockResolvedValue(undefined)

		const result = await transferFunds(validParams())

		expect(result).toEqual({
			success: false,
			error: 'Failed to record transaction',
		})
	})
})

// =============================================================================
// Self-transfer (moving money between the caller's own accounts) was
// originally spec'd here as a dedicated action with its own ownership check.
// Revisited under ADR-014: transferFunds already lets a caller send to any
// shareableId they possess — that's what P2P transfer is — so a self-transfer
// is just the case where sender and receiver resolve to the same userId. The
// UI (AccountPicker) is what restricts the "to" list to the caller's own
// other accounts, but the receiver side never needed a server-side ownership
// check — sending to someone else's shareableId is the whole point of P2P.
//
// The *sender* side is a different story: see "transferFunds —
// authorization" below. An earlier version of this comment reasoned that
// Dwolla's own funding-source/verified-customer requirements were the real
// security boundary there too — that was wrong. Dwolla has no way to know
// which Appwrite user "owns" a funding source from our side; it trusts
// whatever funding-source URL our server sends it. Nothing stopped
// transferFunds from moving money out of a bank that didn't belong to the
// caller until the ownership check below was added (risk-check pass,
// 2026-09-19).
// =============================================================================
describe('transferFunds — self-transfer (same user, two accounts)', () => {
	it('moves money when the sender and receiver bank both belong to the same user', async () => {
		const sameUserReceiver = {
			...receiverBankRow,
			userId: senderBankRow.userId,
		}
		mockTable({ receiver: sameUserReceiver })

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: true, data: null })
		expect(mockCreateTransaction).toHaveBeenCalledWith(
			expect.objectContaining({
				senderId: senderBankRow.userId,
				receiverId: senderBankRow.userId,
				senderBankId: senderBankRow.$id,
				receiverBankId: sameUserReceiver.$id,
			}),
		)
	})
})

describe('transferFunds — authorization', () => {
	it("rejects a sender bank that doesn't belong to the caller", async () => {
		// The signed-in caller is a different user than the one who owns
		// senderBankRow — e.g. an attacker who obtained/guessed another
		// user's bank document ID and tried to use it as their funding
		// source.
		mockTable({
			loggedInUser: {
				...loggedInUserRow,
				$id: 'user-attacker',
				userId: 'user-attacker',
			},
		})

		const result = await transferFunds(validParams())

		expect(result).toEqual({ success: false, error: 'Bank not found' })
		expect(mockCreateTransaction).not.toHaveBeenCalled()
	})
})

describe('transferFunds — verification-tiered limit', () => {
	it('rejects an unverified sender over the unverified limit', async () => {
		mockTable()
		server.use(
			http.get(`${DWOLLA_BASE}/customers/:customerId`, () =>
				HttpResponse.json({ status: 'unverified' }),
			),
		)

		const result = await transferFunds({ ...validParams(), amount: '5000.01' })

		expect(result).toEqual({
			success: false,
			error: 'This exceeds your $5,000 weekly limit',
		})
		expect(mockCreateTransaction).not.toHaveBeenCalled()
	})

	it('allows a verified sender above the unverified limit but within the verified cap', async () => {
		mockTable()
		// Default MSW handler already returns status: 'verified'.

		const result = await transferFunds({ ...validParams(), amount: '7500.00' })

		expect(result).toEqual({ success: true, data: null })
	})

	it('rejects a verified sender over the verified per-transfer limit', async () => {
		mockTable()

		const result = await transferFunds({ ...validParams(), amount: '10000.01' })

		expect(result).toEqual({
			success: false,
			error: 'This exceeds your $10,000 per-transfer limit',
		})
		expect(mockCreateTransaction).not.toHaveBeenCalled()
	})
})
