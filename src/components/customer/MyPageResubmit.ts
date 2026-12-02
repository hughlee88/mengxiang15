/**
 * 再次提交 (HANDOFF 2.5): 마이페이지 stores the earlier inquiry's answers in sessionStorage and opens the detail page
 * with #intent; <InquiryForm> of the same kind + target takes them once (then they are removed). Client only.
 */
const KEY = "m15.resubmit";

export interface ResubmitPrefill {
  kind: "RENT" | "SHOP" | "TOUR";
  /** listing id (RENT) / shop item id (SHOP) / travel product id (TOUR) */
  target: string;
  moveIn?: string | null;
  stayMonths?: number | null;
  stayDays?: number | null;
  people?: number | null;
  date?: string | null;
  message?: string | null;
}

export function saveResubmit(p: ResubmitPrefill) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode: the form simply opens empty */
  }
}

/** the stored answers for this form (call clearResubmit() once applied) */
export function takeResubmit(kind: string, target: string | undefined): ResubmitPrefill | null {
  if (!target) return null;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as ResubmitPrefill;
    if (p.kind !== kind || p.target !== target) return null;
    return p;
  } catch {
    return null;
  }
}

export function clearResubmit() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
