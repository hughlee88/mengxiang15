import { footerRows, type FooterBizLabels, type PublicBusinessInfo } from "@/lib/business-info-view";

/**
 * 사업자 정보 block of the customer footer (전자상거래법 표시 사항). Pure / presentational: used by the customer footer
 * (server, values from settings) and the admin live preview (client). Renders nothing when `info` is null (not configured).
 */
export function BusinessInfoFooter({ info, labels }: { info: PublicBusinessInfo | null; labels: FooterBizLabels }) {
  if (!info) return null;
  return (
    <section className="foot-biz" aria-label={labels["footer.biz.title"]} data-biz="1">
      <b>{labels["footer.biz.title"]}</b>
      <dl>
        {footerRows(info, labels).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd translate="no">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
