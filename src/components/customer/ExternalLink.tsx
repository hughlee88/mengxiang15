/**
 * Optional external link of a business (homepage / landing page): a plain link that opens in a new tab. Never
 * embedded, previewed or fetched by the platform (no external scripts, fonts or images — China access rule). The value
 * is re-checked here (src/lib/external-link.ts) so only http(s) hrefs are ever rendered. Server component.
 */
import { externalLinkHost, safeExternalHref } from "@/lib/external-link";
import { translator, type Locale, type MsgKey } from "@/i18n";

const REL = "noopener noreferrer nofollow ugc";

/** Detail page: full-width button (≥44px tap target) + host name and "external site" note. */
export function ExternalLinkButton({ url, locale, labelKey = "link.visit" }: { url: string | null | undefined; locale: Locale; labelKey?: MsgKey }) {
  const href = safeExternalHref(url);
  if (!href) return null;
  const tr = translator(locale);
  const host = externalLinkHost(href);
  const label = tr(labelKey);
  return (
    <div className="xlink">
      <a className="go ghost" href={href} target="_blank" rel={REL} aria-label={`${label} · ${host} ${tr("link.newTab")}`}>
        {label} ↗
      </a>
      <p className="fine">
        <span translate="no">{host}</span> · {tr("link.note")}
      </p>
    </div>
  );
}

/** Feed card: small link next to "more" (same 44px .more row). */
export function ExternalLinkSmall({ url, locale }: { url: string | null | undefined; locale: Locale }) {
  const href = safeExternalHref(url);
  if (!href) return null;
  const tr = translator(locale);
  const host = externalLinkHost(href);
  return (
    <a className="more xl" href={href} target="_blank" rel={REL} aria-label={`${tr("link.card")} · ${host} ${tr("link.newTab")}`}>
      {tr("link.card")} · <span translate="no">{host}</span> ↗
    </a>
  );
}
