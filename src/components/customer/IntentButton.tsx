"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import type { Locale } from "@/i18n";
import { Modal } from "./Sheet";
import { IconClose } from "./icons";
import type { InquiryKind, InquiryStrings, InquiryTerms, TourLimits } from "./inquiry-keys";
import type { FindCategory } from "@/lib/find-request";

/** the form code is only downloaded when the sheet opens (keeps the detail page light) */
const InquiryForm = dynamic(() => import("./InquiryForm").then((m) => m.InquiryForm), {
  ssr: false,
  loading: () => <div className="empty" role="status" aria-busy="true" />,
});

/**
 * Button → bottom sheet with the inquiry form. Used for 提交意向 (listings), 咨询购买 (shop), 预约咨询 (travel
 * products), 咨询商家 (partners), the paid land report, 我要卖 and 帮我找 (shopCat = the shop section).
 *  - variant "sticky" (default): sticky footer with hint text; "inline": a plain button inside the page
 *  - anchor: the sheet opens directly when the page URL hash is `#<anchor>` (feed CTA links)
 *  - disabledLabel: shows a disabled button instead (sold out)
 *  - price (sticky only): listing detail inquiry bar — price on the left, button on the right, one compact row; the
 *    hint text then lives in the sheet only (keeps the bar low on 320 px screens)
 */
export function IntentButton({
  s, form, kind, listingId, targetId, terms, tour, locale, backHref, variant = "sticky", anchor = "intent", disabledLabel, className, price, shopCat,
}: {
  /** FIND_REQUEST: the shop section the button sits in (luxury | living | beauty) */
  shopCat?: FindCategory;
  price?: { main: string; sub?: string };
  s: { cta: string; hint: string; title: string; close: string };
  form: InquiryStrings;
  kind: InquiryKind;
  listingId?: string;
  targetId?: string;
  terms?: InquiryTerms;
  tour?: TourLimits;
  locale: Locale;
  backHref?: string;
  variant?: "sticky" | "inline";
  anchor?: string;
  disabledLabel?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const titleId = `${anchor}-title`;
  useEffect(() => {
    if (disabledLabel || window.location.hash !== `#${anchor}`) return;
    const h = setTimeout(() => setOpen(true), 0);
    return () => clearTimeout(h);
  }, [anchor, disabledLabel]);
  const button = disabledLabel ? (
    <button type="button" className={className ?? "go"} disabled aria-disabled="true">
      {disabledLabel}
    </button>
  ) : (
    <button type="button" className={className ?? "go"} onClick={() => setOpen(true)} aria-haspopup="dialog">
      {s.cta}
    </button>
  );
  return (
    <>
      {variant === "sticky" && price ? (
        <div className="stick ibar" id={anchor}>
          <div className="ibar-p">
            <b className="price">{price.main}</b>
            {price.sub && <small>{price.sub}</small>}
          </div>
          {button}
        </div>
      ) : variant === "sticky" ? (
        <div className="stick" id={anchor}>
          {s.hint && <p className="fine" style={{ margin: "0 0 8px" }}>{s.hint}</p>}
          {button}
        </div>
      ) : (
        <div id={anchor}>{button}</div>
      )}
      <Modal open={open} onClose={close} labelledBy={titleId} className="sheet">
        <div className="sh">
          <div className="shh">
            <button type="button" className="ib" onClick={close} aria-label={s.close}>
              <IconClose />
            </button>
            <b id={titleId}>{s.title}</b>
          </div>
          <div className="sec" style={{ borderBottom: 0 }}>
            {s.hint && <p className="fine" style={{ marginTop: 0 }}>{s.hint}</p>}
            <InquiryForm
              kind={kind} listingId={listingId} targetId={targetId} locale={locale} s={form} terms={terms} tour={tour} onClose={close} backHref={backHref} shopCat={shopCat}
            />
          </div>
        </div>
      </Modal>
    </>
  );
}
