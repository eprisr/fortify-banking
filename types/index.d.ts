/* eslint-disable no-unused-vars */

declare type SearchParamProps = {
	params: Promise<{ [key: string]: string }>
	searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}

declare type ActionResponse<T> =
	| { success: true; data: T; error?: never }
	| { success: false; data?: never; error: string }

declare type SignInResult =
	| { success: true; mfaRequired: false; data: User }
	| { success: true; mfaRequired: true; challengeId: string }
	| { success: false; error: string }

declare type RecoveryCodesResult =
	| {
			success: true
			challengeRequired: false
			data: import('node-appwrite').Models.MfaRecoveryCodes
	  }
	| { success: true; challengeRequired: true }
	| { success: false; error: string }

declare type SettingKey = 'faceId' | 'twoFactor'

declare type SettingItemBase = {
	Icon: import('lucide-react').LucideIcon
	route: string
	category: string
	label: string
	subText: string
}

// `deps` names the field on `User` this row's state is read from — omit it
// on rows with nothing to reflect (a plain link, or a toggle with no
// backing state yet, e.g. Face ID before it's wired up).
//
// `key` on a status row opts it into special click behavior beyond "navigate
// to `route`" (e.g. two-factor, which confirms + disables in place instead
// of navigating once it's already on) — a status row without one just links.
declare type SettingItem =
	| (SettingItemBase & { kind: 'link' })
	| (SettingItemBase & { kind: 'status'; deps: string; key?: SettingKey })
	| (SettingItemBase & { kind: 'toggle'; key: SettingKey; deps?: string })

// ========================================

declare type SignUpParams = {
	firstName: string
	lastName: string
	email: string
	password: string
}

declare type DwollaParams = {
	address1: string
	city: string
	state: string
	postalCode: string
	dateOfBirth: string
	ssn: string
}

declare type LoginUser = {
	email: string
	password: string
}

declare type User = {
	$id: string
	email: string
	userId: string
	dwollaCustomerUrl: string
	dwollaCustomerId: string
	firstName: string
	lastName: string
	name: string
	address1: string
	city: string
	state: string
	postalCode: string
	dateOfBirth: string
	ssn: string
}

declare type NewUserParams = {
	userId: string
	email: string
	name: string
	password: string
}

declare type Account = {
	id: string
	availableBalance: number
	currentBalance: number
	creditLimit?: number
	officialName: string
	mask: string
	institutionId: string
	institutionName: string
	name: string
	type: string
	subtype: string
	appwriteItemId: string
	shareableId: string
	hasFundingSource: boolean
}

declare type Transaction = {
	id: string
	$id: string
	name: string
	paymentChannel: string
	type: string
	accountId: string
	amount: number
	pending: boolean
	category: string
	date: string
	image: string
	$createdAt: string
	channel: string
	senderBankId: string
	receiverBankId: string
}

declare type Bank = {
	$id: string
	accountId: string
	bankId: string
	accessToken: string
	fundingSourceUrl: string
	userId: string
	shareableId: string
}

declare type AccountTypes =
	| 'depository'
	| 'credit'
	| 'loan '
	| 'investment'
	| 'other'

declare type Category = 'Food and Drink' | 'Travel' | 'Transfer'

declare type CategoryCount = {
	name: string
	count: number
	totalCount: number
}

declare type Receiver = {
	firstName: string
	lastName: string
}

declare type TransferParams = {
	sourceFundingSourceUrl: string
	destinationFundingSourceUrl: string
	amount: string
	idempotencyKey?: string
}

declare type CreateTransferResult =
	| { ok: true; location: string }
	| { ok: false; definitive: boolean; error: string }

declare type AddFundingSourceParams = {
	dwollaCustomerId: string
	processorToken: string
	bankName: string
}

declare type NewDwollaCustomerParams = {
	firstName: string
	lastName: string
	email: string
	type: string
	// address1: string
	// city: string
	// state: string
	// postalCode: string
	// dateOfBirth: string
	// ssn: string
}

declare type DwollaCustomerStatus =
	| 'unverified'
	| 'retry'
	| 'document'
	| 'verified'
	| 'suspended'
	| 'deactivated'

declare type UpdateDwollaCustomerParams = {
	customerUrl: string
	firstName: string
	lastName: string
	email: string
	address1: string
	city: string
	state: string
	postalCode: string
	dateOfBirth: string
	ssn: string
}

declare type Recipient = {
	name: string
	shareableId: string
}

declare type RecentRecipient = {
	name: string
	email: string
	shareableId: string
}

declare type VerifyIdentityParams = {
	address1: string
	city: string
	state: string
	postalCode: string
	dateOfBirth: string
	ssn: string
}

declare type NotificationChannel = 'in_app' | 'push' | 'email'

declare type AppNotification = {
	$id: string
	$createdAt: string
	userId: string
	type: string
	channel: NotificationChannel
	title: string
	body: string
	actionHref?: string
	actionLabel?: string
	read: boolean
}

declare type NotifyParams = {
	userId: string
	type: string
	title: string
	body: string
	actionHref?: string
	actionLabel?: string
	/** Defaults to 'in_app' — the only channel actually delivered today. */
	channel?: NotificationChannel
}

declare interface CreditCardProps {
	account: Account
	userName: string
	showBalance?: boolean
	stackNumber?: number
}

declare interface BankInfoProps {
	account: Account
	appwriteItemId?: string
	type: 'full' | 'card'
}

declare interface HeaderBoxProps {
	type?: 'title' | 'greeting'
	title: string
	subtext: string
	user?: string
}

declare interface MobileNavProps {
	user: User
}

declare interface PageHeaderProps {
	topTitle: string
	bottomTitle: string
	topDescription: string
	bottomDescription: string
	connectBank?: boolean
}

declare interface PaginationProps {
	page: number
	totalPages: number
}

declare interface PlaidLinkProps {
	user: User
	variant?: 'primary' | 'ghost' | 'reconnect' | 'relink'
	text?: string
	dwollaCustomerId?: string
	update?: boolean
	appwriteItemId?: string
	redirectTo?: string
	className?: string
}

// declare type User = sdk.Models.Document & {
//   accountId: string;
//   email: string;
//   name: string;
//   items: string[];
//   accessToken: string;
//   image: string;
// };

declare interface AuthFormProps {
	type: 'sign-in' | 'sign-up'
}

declare interface BankTabItemProps {
	account: Account
	appwriteItemId?: string
}

declare interface TotalBalanceBoxProps {
	accounts: Account[]
	banks: Bank[] & Accoount[]
	totalBanks: number
	totalBalance: number
}

declare interface FooterProps {
	user: User
	type?: 'mobile' | 'desktop'
}

declare interface RightSidebarProps {
	user: User
	transactions: Transaction[]
	banks: Bank[] & Account[]
}

declare interface NavbarProps {
	user?: User
	type: string
	pageTitle?: string
	hasUnreadNotifications?: boolean
}

declare interface TransactionsProps {
	accounts: Account[]
	transactions: Transaction[]
	appwriteItemId: string
	page: number
}

declare interface TransactionHistoryTableProps {
	transactions: Transaction[]
	page: number
}

declare interface CategoryBadgeProps {
	category: string
}

declare interface TransactionTableProps {
	transactions: Transaction[]
}

declare interface CategoryProps {
	category: CategoryCount
}

declare interface DoughnutChartProps {
	accounts: Account[]
}

declare interface PaymentTransferFormProps {
	accounts: Account[]
	currentUser: User
	needsBankLink?: boolean
	isDemo?: boolean
}

// Actions
declare interface getAccountsProps {
	userId: string
}

declare interface getAccountProps {
	appwriteItemId: string
}

declare interface getInstitutionProps {
	institutionId: string
}

declare interface getTransactionsProps {
	accessToken: string
}

declare interface CreateFundingSourceOptions {
	customerId: string // Dwolla Customer ID
	fundingSourceName: string // Dwolla Funding Source Name
	plaidToken: string // Plaid Account Processor Token
	_links: object // Dwolla On Demand Authorization Link
}

declare interface CreateTransactionProps {
	name: string
	email: string
	amount: string
	senderId: string
	senderBankId: string
	receiverId: string
	receiverBankId: string
	note?: string
}

declare interface TransferFundsProps {
	/** One UUID per logical submission attempt, generated on the client (ADR-017). */
	idempotencyKey: string
	senderBankDocumentId: string
	receiverShareableId: string
	amount: string
	recipientName: string
	recipientEmail: string
	note?: string
}

declare interface getTransactionsByBankIdProps {
	bankId: string
}

declare interface SignInProps {
	email: string
	password: string
}
declare interface ForgotPwProps {
	email: string
}
declare interface ResetPwProps {
	userId: string
	secret: string
	password: string
}
declare interface ResendRecoveryProps {
	userId: string
}
declare interface getUserInfoProps {
	userId: string
}

declare interface exchangePublicTokenProps {
	publicToken: string
	user: User
}

declare interface CreateBankAccountProps {
	accessToken: string
	userId: string
	accountId: string
	bankId: string
	fundingSourceUrl?: string
	shareableId: string
}

declare interface getBanksProps {
	userId: string
}

declare interface getBankProps {
	documentId: string
}

declare interface getBankByAccountIdProps {
	accountId: string
}
