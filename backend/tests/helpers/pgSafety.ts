/**
 * Returns a validated TEST_DATABASE_URL only when it is explicitly configured
 * and provably different from DATABASE_URL. Never falls back to production.
 */
export function getSafeTestDatabaseUrl(): string | null {
  const testUrl = (process.env.TEST_DATABASE_URL ?? "").trim();
  const prodUrl = (process.env.DATABASE_URL ?? "").trim();

  if (!testUrl) {
    return null;
  }

  if (prodUrl && testUrl === prodUrl) {
    throw new Error(
      "Refusing to run PostgreSQL integration tests: TEST_DATABASE_URL matches DATABASE_URL"
    );
  }

  return testUrl;
}
