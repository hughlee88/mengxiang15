/**
 * "Open in map app" row (owner decision 2026-12-10): plain https links to 高德 / 百度 / Naver map pages that open in a new
 * tab (the map site offers to open its app). Nothing is embedded, no map script / SDK / iframe is loaded and no Google
 * service is used (China access rule, HANDOFF 2.11). No tracking parameters. Server component.
 *
 *  - tours / partners: the exact point (+ optional "copy Korean address" for taxi drivers / Korean map apps)
 *  - listings: the point is already snapped to ~500 m by the server (toPublicListing.approxLocation) — `approx` only
 *    changes the zoom; this component never sees an exact listing point.
 */
import { MAP_APPS, mapAppUrl, type LatLng, type MapApp } from "@/lib/geo";
import { translator, type Locale, type MsgKey } from "@/i18n";
import { CopyButton } from "./CopyButton";

const REL = "noopener noreferrer nofollow";

export function MapButtons({
  point, name, locale, approx = false, otherUrl, addressKo,
}: {
  point: LatLng | null | undefined;
  /** label shown on the map pin (customer language) */
  name: string;
  locale: Locale;
  approx?: boolean;
  /** legacy optional "map link" field (mapUrl): shown as 其他地图链接 when a point exists, else as the only map link */
  otherUrl?: string | null;
  /** Korean address (ko original) for the copy button; null = no button */
  addressKo?: string | null;
}) {
  const tr = translator(locale);
  const other = otherUrl && /^https:\/\//i.test(otherUrl) ? otherUrl : null;
  if (!point && !other && !addressKo) return null;
  return (
    <div className="maps">
      {point && (
        <div className="maprow" role="group" aria-label={tr("map.group")}>
          {MAP_APPS.map((app: MapApp) => (
            <a key={app} className="pill" href={mapAppUrl(app, point, name, approx)} target="_blank" rel={REL} aria-label={`${tr(`map.${app}` as MsgKey)} ${tr("link.newTab")}`}>
              {tr(`map.${app}` as MsgKey)} ↗
            </a>
          ))}
        </div>
      )}
      {other && (
        <a className="pill" href={other} target="_blank" rel={REL}>
          {tr(point ? "map.other" : "common.map")} ↗
        </a>
      )}
      {addressKo && <CopyButton value={addressKo} label={tr("map.copyKoAddr")} done={tr("map.copiedKoAddr")} failed={tr("common.copyFail")} />}
      {(point || other) && <p className="fine">{tr("map.note")}</p>}
    </div>
  );
}
