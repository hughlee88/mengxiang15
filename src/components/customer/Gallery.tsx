"use client";

import { useCallback, useState } from "react";
import { Modal } from "./Sheet";
import { IconClose } from "./icons";

export interface GalleryGroup {
  key: string;
  label: string;
  count: string;
  /** thumb: 480 px thumbnail shown in the strip (the lightbox loads the full photo) */
  items: { id: string; url: string; thumb?: string | null; alt: string; isReference?: boolean }[];
}
export interface DefectItem {
  id: string;
  url: string;
  thumb?: string | null;
  level: "severe" | "moderate" | "minor";
  levelLabel: string;
  note: string | null;
}

/** Photo strips by category + defect list, both open a full-screen lightbox. */
export function Gallery({
  groups, defects, s,
}: {
  groups: GalleryGroup[];
  defects: DefectItem[];
  s: { photos: string; enlarge: string; close: string; viewer: string; defects: string; asIs: string; ref: string };
}) {
  const [open, setOpen] = useState<{ url: string; alt: string } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  return (
    <>
      {groups.length > 0 && (
        <section className="sec" aria-labelledby="g-photos">
          <h2 id="g-photos">{s.photos}</h2>
          {groups.map((g) => (
            <div key={g.key}>
              <h3>
                {g.label} <span className="fine">{g.count}</span>
              </h3>
              <div className="strip">
                {g.items.map((m) => (
                  <button key={m.id} type="button" aria-label={`${s.enlarge}: ${m.alt}${m.isReference ? ` · ${s.ref}` : ""}`} onClick={() => setOpen({ url: m.url, alt: m.alt })}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- own /api/media */}
                    <img src={m.thumb || m.url} alt="" loading="lazy" decoding="async" />
                    {m.isReference && <span className="reftag" aria-hidden="true">{s.ref}</span>}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
      {defects.length > 0 && (
        <section className="sec" aria-labelledby="g-defects">
          <h2 id="g-defects">{s.defects}</h2>
          {defects.map((d) => (
            <div className="def" key={d.id}>
              <button type="button" aria-label={`${s.enlarge}: ${d.levelLabel}`} onClick={() => setOpen({ url: d.url, alt: d.note ?? d.levelLabel })}>
                {/* eslint-disable-next-line @next/next/no-img-element -- own /api/media */}
                <img src={d.thumb || d.url} alt="" loading="lazy" decoding="async" />
              </button>
              <div>
                <span className={`lv lv-${d.level}`}>{d.levelLabel}</span>
                {d.note && <div>{d.note}</div>}
              </div>
            </div>
          ))}
          <div className="warn" style={{ margin: "8px 0 0" }}>{s.asIs}</div>
        </section>
      )}
      <Modal open={!!open} onClose={close} label={s.viewer} className="lb">
        {open && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- own /api/media */}
            <img src={open.url} alt={open.alt} />
            <button type="button" className="ib" onClick={close} aria-label={s.close}>
              <IconClose />
            </button>
          </>
        )}
      </Modal>
    </>
  );
}
