/**
 * 물건(호실) 식별 키 — one `properties` row per physical unit (2026-12-04 owner request: the same unit at the same address
 * always has the same videos, photos and fixed data; reuse it instead of re-uploading).
 *
 *   normalizedKey = addr | building | dong | ho      (UNIQUE — the unit)
 *   buildingKey   = addr | building | dong           (not unique — all units of one building / 동)
 *
 * Each part is NFKC-normalized, lowercased, whitespace and punctuation removed (a hyphen between digits is kept:
 * "925-1" ≠ "92-51"), and unit suffixes are normalized ("201호" = "201", "101동" = "101", "2층 201호" → ho "201").
 * The address part drops leading 시·도 / 시·군·구 tokens ("제주특별자치도 제주시 노형동 925-1" = "노형동 925-1"): sido / sigungu
 * are separate optional display fields and not part of the identity. 지번 and 도로명 forms of one building give
 * different keys (no geocoding) — staff find them by building name in the search.
 *
 * Shared by server and UI (no server imports).
 */

export interface PropertyAddressInput {
  sido?: string | null;
  sigungu?: string | null;
  /** 지번 또는 도로명 주소, without building name / unit (e.g. "노형동 925-1") */
  addrBase?: string | null;
  /** 건물명 (e.g. "모드니하우스") */
  buildingName?: string | null;
  /** 동 of a multi-building complex (e.g. "101", "A") */
  dong?: string | null;
  /** 호 (e.g. "201") */
  ho?: string | null;
}

export interface ParsedPropertyAddress {
  addrBase: string;
  buildingName: string;
  dong: string;
  ho: string;
}

const SIDO = /(특별자치도|특별자치시|특별시|광역시|도)$/;
const SIGUNGU = /^[가-힣]{1,6}(시|군|구)$/;
/** 읍·면·동·리·가 / 도로명 …로·길 (Hangul word, not a building-dong like "101동") */
const ADDR_WORD = /^[가-힣]+[0-9]*(읍|면|동|리|가|로|길)$/;
/** 지번 / 건물번호: "925-1", "산 12", "925번지" */
const LOT = /^(산)?\d+(-\d+)?(번지)?$/;
const FLOOR = /^(지하|b)?\d+(층|f)$/i;
const HO = /^(b|지하)?\d+호?$/i;
const BUILDING_DONG = /^([0-9a-z]{1,4}|[가나다라마바사아자차카타파하])동$/i;

/** NFKC + lowercase + dash variants → "-" */
function base(s: string | null | undefined): string {
  return (s ?? "").normalize("NFKC").toLowerCase().replace(/[‐‑‒–—―−]/g, "-");
}

/** drop whitespace and punctuation (keep a hyphen between digits) */
function compact(s: string): string {
  return s
    .replace(/(\d)\s*-\s*(?=\d)/g, "$1\u0001")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .replace(/\u0001/g, "-");
}

function tokens(s: string): string[] {
  return base(s)
    .replace(/[,()[\]{}·]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** tokens with "번지" dropped and "925 - 1" re-joined */
function addrTokens(s: string): string[] {
  const t = tokens(s).map((x) => x.replace(/번지$/, ""));
  return t.join(" ").replace(/(\d)\s*-\s*(\d)/g, "$1-$2").split(" ").filter(Boolean);
}

/** index of the first token after leading 시·도 / 시·군·구 tokens (at least one token is kept) */
function regionPrefixEnd(t: readonly string[]): number {
  let i = 0;
  while (i < t.length - 1 && SIDO.test(t[i]!)) i++;
  while (i < t.length - 1 && SIGUNGU.test(t[i]!) && !LOT.test(t[i + 1] ?? "")) i++;
  return i;
}

/** "노형동 925-1" from "제주특별자치도 제주시 노형동 925 - 1 번지" */
export function normalizeAddrBase(s: string | null | undefined): string {
  const joined = addrTokens(s ?? "");
  return compact(joined.slice(regionPrefixEnd(joined)).join(" "));
}

/**
 * Search tokens for a free-text property query, normalized like the key parts so they can be matched (contains)
 * against normalizedKey: leading 시·도 / 시·군·구 dropped (as in normalizeAddrBase) unless nothing else is typed,
 * floors dropped, "601호" / "0601" → "601", "101동" → "101", punctuation removed (hyphen between digits kept).
 * Region-only queries ("제주시") keep their last token (matched against the sido / sigungu columns by the caller).
 */
export function propertySearchTokens(q: string): string[] {
  const t = addrTokens(q);
  const out: string[] = [];
  for (const x of t.slice(regionPrefixEnd(t))) {
    if (FLOOR.test(x)) continue;
    const v = HO.test(x) ? normalizeHo(x) : BUILDING_DONG.test(x) ? normalizeDong(x) : compact(x);
    if (v) out.push(v);
  }
  return out;
}

export function normalizeBuildingName(s: string | null | undefined): string {
  return compact(base(s));
}

/** "101동" → "101", "A동" → "a", "제101동" → "101" */
export function normalizeDong(s: string | null | undefined): string {
  const c = compact(base(s)).replace(/^제/, "").replace(/동$/, "");
  return /^\d+$/.test(c) ? String(Number(c)) : c;
}

/** "201호" → "201", "2층 201호" → "201", "0201" → "201", "B101" → "b101" */
export function normalizeHo(s: string | null | undefined): string {
  let c = compact(base(s)).replace(/^제/, "");
  c = c.replace(/^(지하|b)?\d+(층|f)(?=.)/i, ""); // floor prefix
  c = c.replace(/호$/, "");
  c = c.replace(/^지하/, "b");
  const m = /^(b?)0*(\d+)$/i.exec(c);
  return m ? `${m[1]!.toLowerCase()}${m[2]}` : c;
}

/**
 * Splits a free-text unit address ("제주시 노형동 925-1 모드니하우스 2층 201호", "모드니 하우스 201호", "모드니하우스201")
 * into parts. Heuristic; used for search and when only one text is typed.
 */
export function parsePropertyText(text: string): ParsedPropertyAddress {
  let t = tokens(text).map((x) => x.replace(/번지$/, ""));
  t = t.join(" ").replace(/(\d)\s*-\s*(\d)/g, "$1-$2").split(" ").filter(Boolean);
  // address: leading sido/sigungu, then 읍면동리/도로명 words up to and including a lot number
  let i = 0;
  while (i < t.length && SIDO.test(t[i]!) && !SIGUNGU.test(t[i]!)) i++;
  while (i < t.length && SIGUNGU.test(t[i]!) && !LOT.test(t[i + 1] ?? "")) i++;
  let j = i;
  let lotAt = -1;
  while (j < t.length && (ADDR_WORD.test(t[j]!) || LOT.test(t[j]!))) {
    if (LOT.test(t[j]!)) {
      lotAt = j;
      break;
    }
    j++;
  }
  let addr: string[] = [];
  let rest: string[];
  if (lotAt >= 0) {
    addr = t.slice(i, lotAt + 1);
    rest = t.slice(lotAt + 1);
  } else {
    rest = t.slice(i);
  }
  let ho = "";
  let dong = "";
  // from the end: 호, 층, 동
  while (rest.length) {
    const last = rest[rest.length - 1]!;
    if (!ho && HO.test(last) && rest.length > 1) {
      ho = last;
      rest = rest.slice(0, -1);
    } else if (FLOOR.test(last)) {
      rest = rest.slice(0, -1);
    } else if (!dong && BUILDING_DONG.test(last) && rest.length > 1) {
      dong = last;
      rest = rest.slice(0, -1);
    } else break;
  }
  // "모드니하우스201" / "모드니하우스201호" / "모드니하우스 101동201호"
  if (!ho && rest.length) {
    const last = rest[rest.length - 1]!;
    const m = /^(.*?[^\d\s-])(?:([0-9a-z]{1,4})동)?(\d+)호?$/i.exec(last);
    if (m && m[1]) {
      rest = [...rest.slice(0, -1), m[1]];
      ho = m[3]!;
      if (m[2] && !dong) dong = m[2];
    }
  }
  return { addrBase: addr.join(" "), buildingName: rest.join(" "), dong, ho };
}

export interface PropertyKeys {
  normalizedKey: string;
  buildingKey: string;
  parts: { addr: string; building: string; dong: string; ho: string };
}

/** Keys from structured input or one free text. */
export function propertyKeys(input: PropertyAddressInput | string): PropertyKeys {
  const p: PropertyAddressInput = typeof input === "string" ? parsePropertyText(input) : input;
  let building = p.buildingName ?? "";
  let ho = p.ho ?? "";
  let dong = p.dong ?? "";
  // structured input with the unit typed into the building name ("모드니하우스201") and no ho
  if (!ho.trim() && building.trim()) {
    const parsed = parsePropertyText(building);
    if (parsed.ho && !parsed.addrBase) {
      building = parsed.buildingName;
      ho = parsed.ho;
      if (!dong.trim()) dong = parsed.dong;
    }
  }
  const parts = { addr: normalizeAddrBase(p.addrBase), building: normalizeBuildingName(building), dong: normalizeDong(dong), ho: normalizeHo(ho) };
  const buildingKey = [parts.addr, parts.building, parts.dong].join("|");
  return { normalizedKey: `${buildingKey}|${parts.ho}`, buildingKey, parts };
}

/** UNIQUE identity of a unit (see file header). */
export function normalizePropertyKey(input: PropertyAddressInput | string): string {
  return propertyKeys(input).normalizedKey;
}

/** Identity of the building (/동) — all units share it. */
export function normalizeBuildingKey(input: PropertyAddressInput | string): string {
  return propertyKeys(input).buildingKey;
}

/** Display text: "제주시 노형동 925-1 모드니하우스 101동 201호" */
export function propertyDisplay(p: PropertyAddressInput): string {
  const dong = (p.dong ?? "").trim();
  const ho = (p.ho ?? "").trim();
  return [p.sido, p.sigungu, p.addrBase, p.buildingName, dong ? `${dong}동` : "", ho ? `${ho}호` : ""]
    .map((x) => (x ?? "").trim())
    .filter(Boolean)
    .join(" ");
}

/** Stored display forms: trimmed, unit suffixes ("호", "동") removed so the display does not double them. */
export function cleanPropertyInput(p: PropertyAddressInput) {
  const t = (s: string | null | undefined, max: number) => (s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, max);
  const dong = t(p.dong, 20).replace(/^제/, "").replace(/\s*동$/, "");
  const ho = t(p.ho, 20).replace(/^제/, "").replace(/\s*호$/, "");
  return {
    sido: t(p.sido, 30) || null,
    sigungu: t(p.sigungu, 30) || null,
    addrBase: t(p.addrBase, 200),
    buildingName: t(p.buildingName, 100),
    dong: dong || null,
    ho: ho || null,
  };
}

/** "P-00012" from "p12", "P 12", "P-0012"; null otherwise */
export function parsePropertyNo(input: string | null | undefined): string | null {
  const m = /^\s*[Pp]\s*[-_\s]?\s*0*(\d{1,9})\s*$/.exec(input ?? "");
  if (!m || Number(m[1]) < 1) return null;
  return `P-${m[1]!.padStart(5, "0")}`;
}

/** Display of what the server stores for this input (cleanPropertyInput → propertyDisplay): "101동" / "601호" typed with their suffix are not doubled. UI preview. */
export function storedPropertyDisplay(p: PropertyAddressInput): string {
  return propertyDisplay(cleanPropertyInput(p));
}
