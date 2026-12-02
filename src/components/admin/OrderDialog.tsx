"use client";

import { useId, type ReactNode } from "react";
import { Modal } from "@/components/customer/Sheet";

/** Staff dialog (Escape / backdrop closes, focus returns to the opener) — commerce screens. */
export function OrderDialog({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const id = useId();
  return (
    <Modal open={open} onClose={onClose} labelledBy={id} className="pop">
      <div className="popc cm-dlg">
        <div className="row">
          <h2 id={id}>{title}</h2>
          <button type="button" className="mini sm" onClick={onClose} aria-label="닫기">✕</button>
        </div>
        {children}
      </div>
    </Modal>
  );
}
