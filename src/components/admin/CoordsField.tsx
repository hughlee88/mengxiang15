"use client";

/**
 * "지도 좌표" input (listings, tours, partners). Accepts "33.489011, 126.498302", Google Maps right-click copy, a Naver /
 * Kakao map URL that contains the point, or degrees-minutes-seconds (src/lib/geo.ts parseCoordinates). Shows the parsed
 * point and a "확인" link that opens it in Kakao Map (staff check only). The server validates again.
 *
 * Owner decision 2026-12-12: when nobody enters a point, the server finds it from the Korean address (Kakao, optional
 * KAKAO_REST_API_KEY). A typed point is "직접 입력" and always wins; "직접 입력 좌표 지우기" empties the field so that the
 * next save hands the point back to the automatic search.
 */
import { formatPoint, kakaoUrl, parseCoordinates, toLatLng, type LatLng } from "@/lib/geo";

export const COORDS_HINT = "구글 지도에서 위치를 오른쪽 클릭하면 좌표가 복사됩니다. 붙여 넣으세요.";

/** editor text → API value: undefined = unchanged, null = remove, {lat, lng} = set. Throws Error(Korean message). */
export function coordsToApi(text: string, initialText: string): LatLng | null | undefined {
  const r = parseCoordinates(text);
  if (!r.ok) throw new Error(`지도 좌표: ${r.error}`);
  const before = parseCoordinates(initialText);
  if (formatPoint(r.value) === formatPoint(before.ok ? before.value : null)) return undefined;
  return r.value ? toLatLng(r.value) : null;
}

export type CoordsStatus = "manual" | "geocoded" | "notFound" | "none";

const STATUS_TEXT: Record<CoordsStatus, string> = {
  manual: "직접 입력 — 주소가 바뀌어도 자동으로 바꾸지 않습니다.",
  geocoded: "자동 (주소로 찾음) — 직접 고치면 '직접 입력'으로 저장됩니다.",
  notFound: "주소로 찾지 못함 — 주소를 확인하거나 좌표를 직접 넣으세요.",
  none: "없음 — 주소를 넣고 저장하면 자동으로 찾습니다 (카카오 키가 설정된 경우).",
};

export function CoordsField({
  id, value, onChange, disabled, name, note, status, initial,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  /** pin label for the Kakao check link */
  name: string;
  /** extra note under the hint */
  note?: string;
  /** stored state (staff view coordsStatus); undefined = new item */
  status?: CoordsStatus;
  /** the stored field text, to tell what the next save will do */
  initial?: string;
}) {
  const r = parseCoordinates(value);
  const point = r.ok ? r.value : null;
  const changed = initial !== undefined && value.trim() !== initial.trim();
  return (
    <div style={{ display: "grid", gap: 6 }}>
    <label htmlFor={id}>
      지도 좌표 (선택)
      <input
        id={id} value={value} disabled={disabled} maxLength={2000} placeholder="33.489011, 126.498302" autoComplete="off" spellCheck={false}
        onChange={(e) => onChange(e.target.value)} aria-describedby={`${id}-h`} aria-invalid={!r.ok || undefined}
      />
      <span className="fine" id={`${id}-h`}>
        {COORDS_HINT} 네이버·카카오 지도 주소(좌표가 들어 있는 것)도 됩니다. 비우면 표시하지 않습니다.{note ? ` ${note}` : ""}
      </span>
      {!r.ok && <span className="fine" role="alert" style={{ color: "var(--errInk)" }}>{r.error}</span>}
      {point && (
        <span className="fine">
          위도 {formatPoint(point).split(", ")[0]} · 경도 {formatPoint(point).split(", ")[1]} ·{" "}
          <a href={kakaoUrl(toLatLng(point), name)} target="_blank" rel="noopener noreferrer">확인</a> (카카오맵, 새 창)
        </span>
      )}
    </label>
      {status && (
        <span className="fine" id={`${id}-s`} role="status">
          상태: {changed ? (value.trim() ? "저장하면 '직접 입력'으로 저장됩니다." : "저장하면 주소로 자동으로 찾습니다 (직접 입력 좌표 삭제).") : STATUS_TEXT[status]}
        </span>
      )}
      {status === "manual" && !changed && !disabled && (
        <button type="button" className="mini" style={{ justifySelf: "start" }} onClick={() => onChange("")}>
          직접 입력 좌표 지우기 (주소로 자동 찾기)
        </button>
      )}
    </div>
  );
}
