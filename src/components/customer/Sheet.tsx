"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Modal overlay (bottom sheet / popup / lightbox). Escape and backdrop click close it; focus moves into the
 * dialog and returns to the opener; body scroll is locked; videos on the page are paused.
 */
export function Modal({
  open, onClose, labelledBy, label, className, innerClassName, children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy?: string;
  label?: string;
  className: string;
  innerClassName?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.querySelectorAll("video").forEach((v) => {
      if (!ref.current?.contains(v)) v.pause();
    });
    const first = ref.current?.querySelector<HTMLElement>("button, [href], input, select, textarea");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      opener?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      className={className}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      aria-label={label}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={ref} className={innerClassName} style={{ display: "contents" }}>
        {children}
      </div>
    </div>
  );
}
