import { toCents } from '@/lib/utils'

describe('toCents', () => {
	it.each([
		['25', 2500],
		['25.5', 2550],
		['25.00', 2500],
		['0.01', 1],
		['0.29', 29], // 0.29 * 100 is 28.999999999999996 in floating point
		['1000000.00', 100_000_000],
		[' 12.34 ', 1234],
	])('converts %p to %i cents exactly', (input, cents) => {
		expect(toCents(input)).toBe(cents)
	})

	it.each(['', '12.345', '-5', '1e3', '$5', 'abc', '.5'])(
		'rejects %p',
		(input) => {
			expect(() => toCents(input)).toThrow()
		},
	)
})
