/**
 * Serialization-failure handling for SERIALIZABLE / row-locking transactions. Postgres aborts one side of a conflict
 * with SQLSTATE 40001 (serialization_failure) or 40P01 (deadlock_detected); Prisma surfaces these as P2034 or as a
 * driver error carrying the SQLSTATE. Such a transaction did not change anything and can simply be run again.
 */

/** true for 40001 / 40P01 (Prisma P2034 or the raw driver error). */
export function isSerializationFailure(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const x = e as { code?: unknown; meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown; kind?: unknown } } }; message?: unknown; cause?: unknown };
  if (x.code === "P2034" || x.code === "40001" || x.code === "40P01") return true;
  if (x.meta?.code === "40001" || x.meta?.code === "40P01") return true;
  const cause = x.meta?.driverAdapterError?.cause;
  if (cause && (cause.originalCode === "40001" || cause.originalCode === "40P01" || cause.kind === "TransactionWriteConflict")) return true;
  if (typeof x.message === "string" && /could not serialize access|deadlock detected|write conflict/i.test(x.message)) return true;
  return x.cause !== undefined && x.cause !== e ? isSerializationFailure(x.cause) : false;
}

/** Runs `fn`; on a serialization failure runs it again (`retries` times, default once). Other errors pass through. */
export async function withSerializationRetry<T>(fn: () => Promise<T>, retries = 1): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= retries || !isSerializationFailure(e)) throw e;
    }
  }
}
