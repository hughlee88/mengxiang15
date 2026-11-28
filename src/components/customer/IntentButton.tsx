"use client";

import { useCallback, useEffect, useState } from "react";
import { Modal } from "./Sheet";
import { IconClose } from "./icons";

/** "提交意向" — W1: opens a bottom sheet saying the form opens soon (the real form is W2). */
export function IntentButton({ s }: { s: { cta: string; hint: string; title: string; body: string; close: string } }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    // feed CTA links to #intent → open the sheet directly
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
            <p>{s.body}</p>
            <button type="button" className="go alt" onClick={close}>
              {s.close}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
