export type ApplicationClock = () => Date

export function createApplicationClock(): ApplicationClock {
  const controlled = process.env.TEST_NOW_ISO
  if (!controlled) return () => new Date()

  const database = process.env.DB_NAME ?? ''
  const isExplicitIsolatedTest = process.env.NODE_ENV === 'test'
    && process.env.ALLOW_TEST_DB_RESET === 'true'
    && process.env.RUN_DB_INTEGRATION === 'true'
    && database.endsWith('_test')
    && database === process.env.TEST_DATABASE_NAME

  if (!isExplicitIsolatedTest) throw new Error('TEST_NOW_ISO is restricted to the explicit isolated test database')

  const instant = new Date(controlled)
  if (Number.isNaN(instant.getTime())) throw new Error('TEST_NOW_ISO must be an ISO timestamp')
  return () => new Date(instant)
}
