/* eslint-disable no-prototype-builtins */
import { type ClassValue, clsx } from 'clsx'
import qs from 'query-string'
import { twMerge } from 'tailwind-merge'
import { z } from 'zod'

export function cn(...inputs: ClassValue[]) {
	return twMerge(clsx(inputs))
}

export const siteUrl = (path: string) =>
	`${(process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/+$/, '')}${path}`

export const hardNavigate = (path: string) => {
	window.location.href = path
}

const APPWRITE_ERROR_MESSAGES: Record<string, string> = {
	user_invalid_credentials: 'Incorrect email or password',
	user_password_mismatch: 'Passwords do not match',
	user_blocked: 'This account has been blocked. Please contact support.',
	user_not_found: 'No account found with that information',
	user_already_exists: 'An account with that email already exists',
	user_invalid_token: 'This link is invalid or has expired',
	password_recently_used: "Please choose a password you haven't used recently",
	password_personal_data:
		"Your password can't contain your name, email, or phone number",
	general_argument_invalid:
		"That value doesn't meet the required format. Please check your entry and try again.",
	general_rate_limit_exceeded:
		'Too many attempts. Please wait a moment and try again.',
}

export const handleError = (
	error: any,
	customMessage: string,
	typeOverrides?: Partial<Record<string, string>>,
): ActionResponse<any> => {
	console.error(`${customMessage}:`, error)

	if (typeof error?.type === 'string') {
		return {
			success: false,
			error:
				typeOverrides?.[error.type] ??
				APPWRITE_ERROR_MESSAGES[error.type] ??
				customMessage,
		}
	}

	// Appwrite-specific error extraction
	const message = error?.response?.message || error?.message || customMessage

	return {
		success: false,
		error: message,
	}
}

export const firstDwollaErrorMessage = (error: any): string =>
	error?.body?._embedded?.errors?.[0]?.message ||
	error?.body?.message ||
	'Failed to verify identity. Please check your information and try again.'

// FORMAT DATE TIME
export const formatDateTime = (dateString: Date) => {
	const dateTimeOptions: Intl.DateTimeFormatOptions = {
		weekday: 'short', // abbreviated weekday name (e.g., 'Mon')
		month: 'short', // abbreviated month name (e.g., 'Oct')
		day: 'numeric', // numeric day of the month (e.g., '25')
		hour: 'numeric', // numeric hour (e.g., '8')
		minute: 'numeric', // numeric minute (e.g., '30')
		hour12: true, // use 12-hour clock (true) or 24-hour clock (false)
	}

	const dateDayOptions: Intl.DateTimeFormatOptions = {
		weekday: 'short', // abbreviated weekday name (e.g., 'Mon')
		year: 'numeric', // numeric year (e.g., '2023')
		month: '2-digit', // abbreviated month name (e.g., 'Oct')
		day: '2-digit', // numeric day of the month (e.g., '25')
	}

	const dateOptions: Intl.DateTimeFormatOptions = {
		month: 'short', // abbreviated month name (e.g., 'Oct')
		year: 'numeric', // numeric year (e.g., '2023')
		day: 'numeric', // numeric day of the month (e.g., '25')
	}

	const timeOptions: Intl.DateTimeFormatOptions = {
		hour: 'numeric', // numeric hour (e.g., '8')
		minute: 'numeric', // numeric minute (e.g., '30')
		hour12: true, // use 12-hour clock (true) or 24-hour clock (false)
	}

	const formattedDateTime: string = new Date(dateString).toLocaleString(
		'en-US',
		dateTimeOptions,
	)

	const formattedDateDay: string = new Date(dateString).toLocaleString(
		'en-US',
		dateDayOptions,
	)

	const formattedDate: string = new Date(dateString).toLocaleString(
		'en-US',
		dateOptions,
	)

	const formattedTime: string = new Date(dateString).toLocaleString(
		'en-US',
		timeOptions,
	)

	return {
		dateTime: formattedDateTime,
		dateDay: formattedDateDay,
		dateOnly: formattedDate,
		timeOnly: formattedTime,
	}
}

export function formatRelativeTime(dateString: string): string {
	const diffMs = Date.now() - new Date(dateString).getTime()
	const minutes = Math.floor(diffMs / 60_000)
	const hours = Math.floor(diffMs / 3_600_000)
	const days = Math.floor(diffMs / 86_400_000)

	if (minutes < 1) return 'Just now'
	if (minutes < 60) return `${minutes}m ago`
	if (hours < 24) return `${hours}h ago`
	if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`

	return new Date(dateString).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
	})
}

export function getCurrentMonthName(): string {
	return new Date().toLocaleString('default', { month: 'long' })
}

export function getTrailingMonthsYYYYMM(monthsBack = 13) {
	const months: string[] = []
	const today = new Date()

	for (let i = monthsBack; i >= 0; i--) {
		const date = new Date(today.getFullYear(), today.getMonth() - i, 1)
		const year = date.getFullYear()
		const month = String(date.getMonth() + 1).padStart(2, '0')
		months.push(`${year}-${month}-01`)
	}

	return months
}

export function formatAmount(amount: number): string {
	const formatter = new Intl.NumberFormat('en-US', {
		style: 'currency',
		currency: 'USD',
		minimumFractionDigits: 2,
	})

	return formatter.format(amount)
}

const ONES = [
	'',
	'one',
	'two',
	'three',
	'four',
	'five',
	'six',
	'seven',
	'eight',
	'nine',
	'ten',
	'eleven',
	'twelve',
	'thirteen',
	'fourteen',
	'fifteen',
	'sixteen',
	'seventeen',
	'eighteen',
	'nineteen',
]
const TENS = [
	'',
	'',
	'twenty',
	'thirty',
	'forty',
	'fifty',
	'sixty',
	'seventy',
	'eighty',
	'ninety',
]

const threeDigitsToWords = (n: number): string => {
	let words = ''
	if (n >= 100) {
		words += `${ONES[Math.floor(n / 100)]} hundred`
		n %= 100
		if (n > 0) words += ' '
	}
	if (n >= 20) {
		words += TENS[Math.floor(n / 10)]
		if (n % 10 > 0) words += `-${ONES[n % 10]}`
	} else if (n > 0) {
		words += ONES[n]
	}
	return words
}

export function amountToWords(amount: number): string {
	const dollars = Math.floor(amount)
	const cents = Math.round((amount - dollars) * 100)
	if (dollars === 0 && cents === 0) return 'Zero dollars'

	let dollarWords = ''
	if (dollars === 0) {
		dollarWords = 'zero'
	} else {
		const thousands = Math.floor(dollars / 1000)
		const remainder = dollars % 1000
		if (thousands > 0)
			dollarWords += `${threeDigitsToWords(thousands)} thousand`
		if (remainder > 0) {
			dollarWords += (thousands > 0 ? ' ' : '') + threeDigitsToWords(remainder)
		}
	}
	dollarWords += dollars === 1 ? ' dollar' : ' dollars'
	if (cents > 0) {
		dollarWords += ` and ${threeDigitsToWords(cents)}${cents === 1 ? ' cent' : ' cents'}`
	}

	return dollarWords.charAt(0).toUpperCase() + dollarWords.slice(1)
}

export const TRANSFER_LIMITS = { verified: 10_000, unverified: 5_000 } as const

/**
 * Converts a dollar amount string with at most two decimals ("25", "25.5",
 * "25.00") to integer cents, without floating-point math: 0.1 + 0.2 is not a
 * banking number. Throws on anything else.
 */
export const toCents = (amount: string): number => {
	const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim())
	if (!match) throw new Error(`Not a dollar amount: ${amount}`)
	const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
	if (!Number.isSafeInteger(cents)) throw new Error(`Amount too large: ${amount}`)
	return cents
}

export const parseStringify = (value: any) => JSON.parse(JSON.stringify(value))

export const removeSpecialCharacters = (value: string) => {
	return value.replace(/[^\w\s]/gi, '')
}

interface UrlQueryParams {
	params: string
	key: string
	value: string
}

export function formUrlQuery({ params, key, value }: UrlQueryParams) {
	const currentUrl = qs.parse(params)

	currentUrl[key] = value

	return qs.stringifyUrl(
		{
			url: window.location.pathname,
			query: currentUrl,
		},
		{ skipNull: true },
	)
}

export function getAccountTypeColors(type: AccountTypes) {
	switch (type) {
		case 'depository':
			return {
				bg: 'bg-plum-tint',
				lightBg: 'bg-plum/15',
				title: 'text-plum',
				subText: 'text-plum/70',
			}

		case 'credit':
			return {
				bg: 'bg-success-25',
				lightBg: 'bg-success-100',
				title: 'text-success-900',
				subText: 'text-success-700',
			}

		default:
			return {
				bg: 'bg-gold/10',
				lightBg: 'bg-gold/20',
				title: 'text-ink',
				subText: 'text-gray-600',
			}
	}
}

export function countTransactionCategories(
	transactions: Transaction[],
): CategoryCount[] {
	const categoryCounts: { [category: string]: number } = {}
	let totalCount = 0

	// Iterate over each transaction
	transactions &&
		transactions.forEach((transaction) => {
			// Extract the category from the transaction
			const category = transaction.category

			// If the category exists in the categoryCounts object, increment its count
			if (categoryCounts.hasOwnProperty(category)) {
				categoryCounts[category]++
			} else {
				// Otherwise, initialize the count to 1
				categoryCounts[category] = 1
			}

			// Increment total count
			totalCount++
		})

	// Convert the categoryCounts object to an array of objects
	const aggregatedCategories: CategoryCount[] = Object.keys(categoryCounts).map(
		(category) => ({
			name: category,
			count: categoryCounts[category],
			totalCount,
		}),
	)

	// Sort the aggregatedCategories array by count in descending order
	aggregatedCategories.sort((a, b) => b.count - a.count)

	return aggregatedCategories
}

export function extractCustomerIdFromUrl(url: string) {
	// Split the URL string by '/'
	const parts = url.split('/')

	// Extract the last part, which represents the customer ID
	const customerId = parts[parts.length - 1]

	return customerId
}

export const getTransactionStatus = (date: Date) => {
	const today = new Date()
	const twoDaysAgo = new Date(today)
	twoDaysAgo.setDate(today.getDate() - 2)

	return date > twoDaysAgo ? 'Processing' : 'Success'
}

interface SumByKeyOptions {
	strict?: boolean
}

export const sumTransTotalsByKey = <T extends Record<string, unknown>>(
	arr: T[],
	key: keyof T,
	valueKey: keyof T,
	{ strict = false }: SumByKeyOptions = {},
): Record<string, number> => {
	if (!Array.isArray(arr)) {
		throw new TypeError('First argument must be an array')
	}

	return arr.reduce<Record<string, number>>((acc, obj) => {
		const isValid =
			obj && typeof obj === 'object' && key in obj && valueKey in obj
		if (!isValid) {
			if (strict)
				throw new TypeError(
					`Entry missing "${String(key)}" or "${String(valueKey)}": ${JSON.stringify(obj)}`,
				)
			return acc
		}

		const value = Number(obj[valueKey])
		if (Number.isNaN(value)) {
			if (strict)
				throw new TypeError(
					`Non-numeric value for "${String(valueKey)}": ${obj[valueKey]}`,
				)
			return acc
		}

		const groupKey = String(obj[key])
		acc[groupKey] = value > 0 ? (acc[groupKey] || 0) + value : acc[groupKey]
		return acc
	}, Object.create(null))
}

/********************************
 ******** SANITIZATION **********
 ********************************/
const stripControlChars = (value: string) =>
	value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')

/** Letters (any script) plus the punctuation real names actually use. */
const NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M}'\- ]*$/u

export const nameField = (label: string, maxLength = 50) =>
	z
		.string()
		.trim()
		.min(1, { error: `${label} is Required` })
		.max(maxLength, {
			error: `${label} must be ${maxLength} characters or fewer`,
		})
		.regex(NAME_PATTERN, {
			error: `${label} contains characters that aren't allowed`,
		})

export const freeTextField = (maxLength: number) =>
	z.string().trim().max(maxLength).transform(stripControlChars)

export const obscureEmail = (email: string) => {
	const atIndex = email.indexOf('@')
	if (atIndex <= 0) return email // no local part to obscure

	const local = email.slice(0, atIndex)
	const domain = email.slice(atIndex)

	// Too short to show a distinct first + middle + last char — mask it whole
	// rather than reveal the entire local part.
	if (local.length <= 2) return '•••••' + domain

	return local[0] + '•••••' + local[local.length - 1] + domain
}

/********************************
 ************ SCHEMA ************
 ********************************/

export const transferFormSchema = () =>
	z.object({
		senderBank: z.string().min(4, 'Please select a valid bank account'),
		recipientName: nameField('Recipient name'),
		recipientEmail: z.email('Invalid email address'),
		sharableId: z.string().min(8, 'Please select a valid sharable Id'),
		amount: z.string().min(4, 'Amount is too short'),
		note: freeTextField(500).optional(),
	})

// Trimmed + lowercased so a mobile keyboard's autocapitalize-first-letter
// behavior (e.g. "Someone@gmail.com") can't turn a correct email into a
// mismatched credential — email auth should never be case-sensitive.
const emailField = z.email('A Valid Email is Required').trim().toLowerCase()

// Single source of truth for both the password's Zod validation and the
// live checklist rendered in the UI (see SignUpForm).
export const passwordRequirements: {
	label: string
	test: (password: string) => boolean
}[] = [
	{ label: 'At least 8 characters', test: (password) => password.length >= 8 },
	{
		label: 'Uppercase letter',
		test: (password) => /[A-Z]/.test(password),
	},
	{ label: 'A number', test: (password) => /[0-9]/.test(password) },
	{
		label: 'Special character',
		test: (password) => /[^A-Za-z0-9]/.test(password),
	},
]

export const passwordField = passwordRequirements.reduce(
	(schema, { label, test }) => schema.refine(test, { message: label }),
	z.string().max(64, { error: 'Less than 64 characters' }),
)

export const signinSchema = z.object({
	email: emailField,
	password: z.string().min(1, { error: 'Password is Required' }),
})

export const mfaChallengeSchema = (length: number) =>
	z.object({
		code: z
			.string()
			.length(length, { error: `Enter all ${length} characters` }),
	})

export const forgotPwSchema = z.object({
	email: emailField,
})

export const resetPwSchema = z
	.object({
		password: passwordField,
		confirmPassword: passwordField,
	})
	.superRefine(({ confirmPassword, password }, ctx) => {
		if (confirmPassword !== password) {
			ctx.addIssue({
				code: 'custom',
				message: 'Passwords must match',
				path: ['confirmPassword'],
			})
		}
	})

export const signupSchema = z.object({
	firstName: nameField('First name'),
	lastName: nameField('Last name'),
	email: emailField,
	password: passwordField,
	agreeToTerms: z.boolean().refine((val) => val === true, {
		error: 'You must agree to the Terms and Conditions',
	}),
})

export const waitlistSchema = z.object({
	email: emailField,
})

export const dwollaSchema = z.object({
	address1: z
		.string()
		.trim()
		.min(5, { error: 'Enter a valid street address' })
		.max(50),
	city: z.string().trim().min(2, { error: 'City is required' }).max(50),
	state: z
		.string()
		.trim()
		.regex(/^[A-Za-z]{2}$/, { error: 'Enter a 2-letter state code' })
		.transform((value) => value.toUpperCase()),
	postalCode: z
		.string()
		.trim()
		.regex(/^\d{5}(-\d{4})?$/, { error: 'Enter a valid ZIP code' }),
	// Dwolla expects YYYY-MM-DD on the wire; the KYC form displays and
	// collects MM/DD/YYYY and converts before this schema ever sees it.
	dateOfBirth: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Enter a valid date of birth' })
		.refine(
			(value) => {
				const dob = new Date(value)
				if (Number.isNaN(dob.getTime())) return false
				const eighteenYearsAgo = new Date()
				eighteenYearsAgo.setFullYear(eighteenYearsAgo.getFullYear() - 18)
				return dob <= eighteenYearsAgo
			},
			{ error: 'You must be at least 18 years old' },
		),
	ssn: z
		.string()
		.transform((value) => value.replace(/\D/g, ''))
		.pipe(
			z.string().regex(/^(\d{4}|\d{9})$/, {
				error: 'Enter the last 4 digits of your SSN',
			}),
		),
})
