import { describe, expect, it } from "vitest";
import { mergeRoundingRows, samePartyAndPayee } from "@/server/settlement/display";
import { maskAccountNo, maskDigitsInText } from "@/server/settlement/payee-bank";

describe("settlement display helpers", () => {
  it("masks an account number to the last 4 digits", () => {
    expect(maskAccountNo("352-1234-5678-90")).toBe("****7890");
    expect(maskAccountNo("12")).toBe("****12");
    expect(maskAccountNo("")).toBe("");
    expect(maskAccountNo(null)).toBe("");
  });

  it("masks every digit of a memo but the last 4", () => {
    expect(maskDigitsInText("은행A 123-456-7890 예금주B")).toBe("은행A ***-***-7890 예금주B");
    expect(maskDigitsInText("계좌 메모 없음")).toBe("계좌 메모 없음");
    expect(maskDigitsInText("123")).toBe("123");
  });

  it("folds the rounding remainder row into its party's row (display only)", () => {
    const rows = [
      { partyCode: "A", accountKind: "STORE", accountId: "s1", note: null, ratioBp: 800, amount: 26_666, isRemainder: false },
      { partyCode: "P", accountKind: null, accountId: null, note: null, ratioBp: 8000, amount: 266_666, isRemainder: false },
      { partyCode: "P", accountKind: null, accountId: null, note: null, ratioBp: 0, amount: 2, isRemainder: true },
    ];
    const m = mergeRoundingRows(rows, samePartyAndPayee);
    expect(m).toHaveLength(2);
    expect(m[1]).toMatchObject({ partyCode: "P", ratioBp: 8000, amount: 266_668, roundingAmount: 2, isRemainder: true });
    expect(m[0]).toMatchObject({ amount: 26_666, roundingAmount: 0, isRemainder: false });
    // input rows are not changed
    expect(rows[1]!.amount).toBe(266_666);
    // Σ unchanged
    expect(m.reduce((a, r) => a + r.amount, 0)).toBe(rows.reduce((a, r) => a + r.amount, 0));
  });

  it("keeps a remainder row without a matching party row", () => {
    const m = mergeRoundingRows([{ partyTypeId: "x", ratioBp: 0, amount: 3, isRemainder: true }], samePartyAndPayee);
    expect(m).toEqual([{ partyTypeId: "x", ratioBp: 0, amount: 3, isRemainder: true, roundingAmount: 3 }]);
  });
});
