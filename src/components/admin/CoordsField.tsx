"use client";

/**
 * "지도 좌표" input (listings, tours, partners). Accepts "33.489011, 126.498302", Google Maps right-click copy, a Naver /
 * Kakao map URL that contains the point, or degrees-minutes-seconds (src/lib/geo.ts parseCoordinates). Shows the parsed
 * point and a "확인" link that opens it in Kakao Map (staff check only). The server validates again.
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

export function CoordsField({
  id, value, onChange, disabled, name, note,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  /** pin label for the Kakao check link */
  name: string;
  /** extra note under the hint */
  note?: string;
}) {
  const r = parseCoordinates(value);
  const point = r.ok ? r.value : null;
  return (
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
  );
}
