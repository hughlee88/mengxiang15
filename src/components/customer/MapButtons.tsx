/**
 * Customer location block (owner decisions 2026-12-10 / 2026-12-12): plain https links to map sites that open in a new
 * tab (the map site offers to open its app) plus copy-address buttons. Nothing is embedded, no map script / SDK / iframe
 * is loaded and no Google service is used (China access rule, HANDOFF 2.11). No tracking parameters. Server component.
 *
 * Rules (src/lib/geo.ts placeLinks, unit-tested):
 *  - 高德 / 百度: marker links when the place has a point (staff-entered or geocoded from the Korean address); without a
 *    point no button, a hint to paste the address into the app's search box instead
 *  - Naver / Kakao: the point, else a search for the registered Korean address
 *  - 复制中文地址 (published Chinese translation only) / 复制韩文地址 (Korean original), each with a short hint
 * Listings, tours, partners and travel products (via their tour) all show exact points.
 */
import { placeLinks, type LatLng } from "@/lib/geo";
import { translator, type Locale, type MsgKey } from "@/i18n";
import { CopyButton } from "./CopyButton";

const REL = "noopener noreferrer nofollow";

export function MapButtons({
  point, name, locale, otherUrl, addressKo, addressZh,
}: {
  point: LatLng | null | undefined;
  /** label shown on the map pin (customer language) */
  name: string;
  locale: Locale;
  /** legacy optional "map link" field (mapUrl): shown as 其他地图链接 when a point exists, else as 打开地图 */
  otherUrl?: string | null;
  /** Korean address (original) — Korean map app search + copy button; null = none */
  addressKo?: string | null;
  /** published Chinese translation of the address — copy button for 高德 / 百度 search; null = none */
  addressZh?: string | null;
}) {
  const tr = translator(locale);
  const other = otherUrl && /^https:\/\//i.test(otherUrl) ? otherUrl : null;
  const x = placeLinks({ point, name, addressKo, addressZh });
  if (!x.cn.length && !x.ko.length && !other && !x.copyKo && !x.copyZh) return null;
  const link = (app: string, url: string) => (
    <a key={app} className="pill" href={url} target="_blank" rel={REL} aria-label={`${tr(`map.${app}` as MsgKey)} ${tr("link.newTab")}`}>
      {tr(`map.${app}` as MsgKey)} ↗
    </a>
  );
  return (
    <div className="maps">
      {x.cn.length > 0 && (
        <div className="maprow" role="group" aria-label={tr("map.groupCn")}>
          {x.cn.map((l) => link(l.app, l.url))}
        </div>
      )}
      {x.cnHint && <p className="fine">{tr("map.cnNoPin")}</p>}
      {x.ko.length > 0 && (
        <div className="maprow" role="group" aria-label={tr("map.groupKo")}>
          {x.ko.map((l) => link(l.app, l.url))}
        </div>
      )}
      {other && (
        <a className="pill" href={other} target="_blank" rel={REL}>
          {tr(point ? "map.other" : "common.map")} ↗
        </a>
      )}
      {x.copyZh && (
        <div className="mapcopy">
          <CopyButton value={x.copyZh} label={tr("map.copyZhAddr")} done={tr("map.copiedZhAddr")} failed={tr("common.copyFail")} />
          <p className="fine">{tr("map.copyZhHint")}</p>
        </div>
      )}
      {x.copyKo && (
        <div className="mapcopy">
          <CopyButton value={x.copyKo} label={tr("map.copyKoAddr")} done={tr("map.copiedKoAddr")} failed={tr("common.copyFail")} />
          <p className="fine">{tr("map.copyKoHint")}</p>
        </div>
      )}
      {(x.cn.length > 0 || x.ko.length > 0 || other) && <p className="fine">{tr("map.note")}</p>}
    </div>
  );
}
