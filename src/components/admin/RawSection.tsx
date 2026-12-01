"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import type { StaffListing } from "./ListingEditor";
import { RawAssetTable } from "./RawAssets";
import { useMe } from "./StaffShell";
import type { RawList } from "./upload";

/** 원본 자료 (listing editor): link to 자료 올리기 with this number + the uploaded originals (ADMIN: promote photos). */
export function RawSection({ l, onChange }: { l: StaffListing; onChange: (l: StaffListing) => void }) {
  const me = useMe();
  const [raw, setRaw] = useState<RawList | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setRaw(await api<RawList>(`/api/listings/${l.id}/raw`));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, [l.id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);
  const href = `/admin/upload?no=${encodeURIComponent(l.listingNo)}`;
  const waiting = raw?.items.filter((a) => a.status === "uploaded").length ?? 0;
  return (
    <section className="asec" aria-labelledby="s-raw">
      <h2 id="s-raw">원본 자료 <span className="lock">사진·영상·서류 원본</span></h2>
      <p className="fine" style={{ marginTop: 0 }}>
        분류·편집 없이 원본 그대로 올리면 됩니다. 영상 편집과 사진 분류는 플랫폼이 처리합니다.
        {me.role === "ADMIN" && " 운영자는 아래에서 사진을 분류해 매물 사진으로 등록합니다."}
      </p>
      <div className="acts-row">
        <Link className="mini pri" href={href}>자료 올리기 ({l.listingNo})</Link>
        {raw && <span className="fine">올린 자료 {raw.items.length}개 · 처리 대기 {waiting}개</span>}
      </div>
      <ErrorBox error={err} />
      {raw && raw.items.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <RawAssetTable listing={l} items={raw.items} onChanged={load} onPromoted={onChange} />
        </div>
      )}
    </section>
  );
}
