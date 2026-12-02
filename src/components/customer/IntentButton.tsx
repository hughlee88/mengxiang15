"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import type { Locale } from "@/i18n";
import { Modal } from "./Sheet";
import { IconClose } from "./icons";
import type { InquiryStrings, InquiryTerms } from "./inquiry-keys";

/** the form code is only downloaded when the sheet opens (keeps the detail page light) */
const InquiryForm = dynamic(() => import("./InquiryForm").then((m) => m.InquiryForm), {
  ssr: false,
  loading: () => <div className="empty" role="status" aria-busy="true" />,
});

/** "提交意向" sticky button → bottom sheet with the inquiry form. The feed CTA links to #intent and opens it directly. */
export function IntentButton({
  s, form, kind, listingId, terms, locale,
}: {
  s: { cta: string; hint: string; title: string; close: string };
  form: InquiryStrings;
  kind: "RENT" | "ESTATE";
  listingId: string;
  terms: InquiryTerms;
  locale: Locale;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (window.location.hash !== "#intent") return;
    const h = setTimeout(() => setOpen(true), 0);
    return () => clearTimeout(h);
  }, []);
  return (
    <>
      <div className="stick" id="intent">
        <p className="fine" style={{ margin: "0 0 8px" }}>{s.hint}</p>
        <button type="button" className="go" onClick={() => setOpen(true)} aria-haspopup="dialog">
          {s.cta}
        </button>
      </div>
      <Modal open={open} onClose={close} labelledBy="intent-title" className="sheet">
        <div className="sh">
          <div className="shh">
            <button type="button" className="ib" onClick={close} aria-label={s.close}>
              <IconClose />
            </button>
            <b id="intent-title">{s.title}</b>
          </div>
          <div className="sec" style={{ borderBottom: 0 }}>
            <p className="fine" style={{ marginTop: 0 }}>{s.hint}</p>
            <InquiryForm kind={kind} listingId={listingId} locale={locale} s={form} terms={terms} onClose={close} />
          </div>
        </div>
      </Modal>
    </>
  );
}
