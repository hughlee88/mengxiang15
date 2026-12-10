import { api } from "./api";

/** 거래 중단 confirmation (owner decision 2026-12-10). Server: src/server/partner-status.ts */
export type PartnerKind = "agency" | "office" | "supplier";

interface Impact {
  kind: PartnerKind;
  active: boolean;
  accounts: number;
  items: { tours?: number; travelProducts?: number; listings?: number; shopItems?: number };
}

const KIND_KO: Record<PartnerKind, { who: string; staff: string; items: string; off: string; on: string }> = {
  agency: { who: "여행사", staff: "여행사 로그인 계정", items: "관광지·여행 상품", off: "거래 중지", on: "거래 중" },
  office: { who: "중개사무소", staff: "중개사 로그인 계정", items: "매물", off: "운영 중지", on: "운영 중" },
  supplier: { who: "상품 공급자", staff: "", items: "이 공급자에게 매입한 쇼핑 상품", off: "거래 중지", on: "거래 중" },
};

/** Korean confirmation text for deactivating a partner (exported for tests) */
export function deactivationMessage(kind: PartnerKind, name: string, impact: Impact | null): string {
  const k = KIND_KO[kind];
  const lines = [`'${name}' ${k.who}를 '${k.off}'(으)로 바꿀까요?`, ""];
  if (kind !== "supplier")
    lines.push(`· ${k.staff}${impact ? ` ${impact.accounts}개가` : "이"} 바로 사용 중지되고 로그아웃됩니다.`);
  if (impact) {
    const it = impact.items;
    const n =
      kind === "agency" ? `관광지 ${it.tours ?? 0}개, 여행 상품 ${it.travelProducts ?? 0}개` : kind === "office" ? `공개 중인 매물 ${it.listings ?? 0}건` : `공개 중인 상품 ${it.shopItems ?? 0}개`;
    lines.push(`· ${k.items}(${n})이 고객 화면에서 숨겨집니다. 새 문의도 받지 않습니다.`);
  } else lines.push(`· ${k.items}이 고객 화면에서 숨겨집니다. 새 문의도 받지 않습니다.`);
  lines.push(
    `· 자료는 지우지 않습니다. 다시 '${k.on}'(으)로 바꾸면 상품이 다시 보이고${kind !== "supplier" ? ", 이번에 중지된 계정만 다시 사용할 수 있게 됩니다(따로 사용 중지한 계정은 그대로)" : ""}.`,
  );
  return lines.join("\n");
}

/** asks the operator before deactivating; counts come from GET /api/admin/partner-impact (text without counts if it fails) */
export async function confirmDeactivation(kind: PartnerKind, id: string, name: string): Promise<boolean> {
  const impact = await api<Impact>(`/api/admin/partner-impact?kind=${kind}&id=${encodeURIComponent(id)}`).catch(() => null);
  return window.confirm(deactivationMessage(kind, name, impact));
}
