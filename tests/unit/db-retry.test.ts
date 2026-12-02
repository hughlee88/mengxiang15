/** Serialization-failure detection / single retry (src/server/db/retry.ts). Pure. */
import { describe, expect, it } from "vitest";
import { isSerializationFailure, withSerializationRetry } from "@/server/db/retry";

describe("serialization retry", () => {
  it("detects Prisma P2034, SQLSTATE 40001 / 40P01 (direct, meta, driver adapter cause, message)", () => {
    expect(isSerializationFailure({ code: "P2034" })).toBe(true);
    expect(isSerializationFailure({ code: "P2010", meta: { code: "40001" } })).toBe(true);
    expect(isSerializationFailure({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40P01" } } } })).toBe(true);
    expect(isSerializationFailure(new Error("could not serialize access due to concurrent update"))).toBe(true);
    expect(isSerializationFailure({ cause: { code: "40001" } })).toBe(true);
    expect(isSerializationFailure(new Error("PAYOUT_LOCKED"))).toBe(false);
    expect(isSerializationFailure({ code: "P2002" })).toBe(false);
    expect(isSerializationFailure(null)).toBe(false);
  });

  it("retries once on a serialization failure, never on other errors", async () => {
    let n = 0;
    await expect(withSerializationRetry(async () => (++n === 1 ? Promise.reject({ code: "P2034" }) : "ok"))).resolves.toBe("ok");
    expect(n).toBe(2);
    n = 0;
    await expect(withSerializationRetry(async () => { n++; throw { code: "P2034" }; })).rejects.toEqual({ code: "P2034" });
    expect(n).toBe(2);
    n = 0;
    await expect(withSerializationRetry(async () => { n++; throw new Error("other"); })).rejects.toThrow("other");
    expect(n).toBe(1);
  });
});
