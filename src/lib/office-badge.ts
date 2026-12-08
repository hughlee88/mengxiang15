/**
 * "已登记中介 / 등록 중개사무소 / Licensed agency" badge rule (customer feed + detail).
 * Shown only when the listing's broker office is active and carries a real 중개사무소 개설등록번호 (BrokerOffice.regNo).
 * Placeholders typed while the number is still unknown ("확인 중", "确认中", "-", "TBD"…) do not count.
 * Customers get only the boolean (the number itself stays in the legal-disclosure card).
 */
const PLACEHOLDER = /확인|미정|없음|예정|입력|確認|确认|待定|未定|暂无|tbd|n\/a|pending|unknown|none|sample|샘플|样例|xxx/i;

export function isRegisteredOffice(o: { active: boolean; regNo: string | null | undefined } | null | undefined): boolean {
  if (!o || !o.active) return false;
  const reg = (o.regNo ?? "").trim();
  if (!reg || PLACEHOLDER.test(reg)) return false;
  // a registration number always has digits (e.g. 제50110-2020-00012호); a few digits at least
  return (reg.match(/\d/g) ?? []).length >= 4;
}
