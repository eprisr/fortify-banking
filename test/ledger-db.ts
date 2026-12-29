/**
 * Disposable Postgres databases for the ledger tests (ADR-016/017).
 *
 * TEST_DATABASE_URL points at a server the tests may freely create and drop
 * databases on. Each test file gets its own database, named after the file,
 * rebuilt from the real migrations in drizzle/ on every run, so files that
 * Jest runs in parallel never touch each other's data.
 *
 * CI provides TEST_DATABASE_URL (a Postgres service in ci.yml) and fails if
 * it's missing; locally the ledger suites skip with a notice.
 */
import path from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'
import type { LedgerDb } from '@/lib/server/ledger/db'
import * as schema from '@/lib/server/ledger/schema'

export const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl && process.env.CI) {
	throw new Error('TEST_DATABASE_URL must be set in CI for the ledger tests')
}

/** `describe` when a test database is available, `describe.skip` otherwise. */
export const describeWithLedgerDb = (name: string, fn: () => void) => {
	if (!testDatabaseUrl) {
		console.warn(`Skipping "${name}": TEST_DATABASE_URL is not set`)
		return describe.skip(name, fn)
	}
	return describe(name, fn)
}

/**
 * Drops and recreates the database `ledger_test_<suffix>`, applies every
 * migration, and returns a connected Drizzle client plus a close function.
 */
export async function createLedgerTestDb(
	suffix: string,
): Promise<{ db: LedgerDb; pool: Pool; close: () => Promise<void> }> {
	if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is not set')
	if (!/^[a-z0-9_]+$/.test(suffix)) {
		throw new Error(`Invalid test database suffix: ${suffix}`)
	}
	const name = `ledger_test_${suffix}`

	const admin = new Pool({ connectionString: testDatabaseUrl, max: 1 })
	try {
		await admin.query(`drop database if exists ${name} with (force)`)
		await admin.query(`create database ${name}`)
	} finally {
		await admin.end()
	}

	const url = new URL(testDatabaseUrl)
	url.pathname = `/${name}`
	const pool = new Pool({ connectionString: url.toString(), max: 5 })
	const db = drizzle(pool, { schema })
	await migrate(db, { migrationsFolder: path.join(process.cwd(), 'drizzle') })

	return { db, pool, close: () => pool.end() }
}
