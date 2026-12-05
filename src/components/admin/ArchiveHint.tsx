"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "./api";
import { useMe } from "./StaffShell";
import { formatBytes } from "./upload";

/** Admin home: how many raw originals could be moved to the PC (원본 보관). Reminder only — nothing is deleted automatically. */
export function ArchiveHint() {
  const me = useMe();
  const allowed = me.permissions.includes("archive:manage");
  const [s, setS] = useState<{ count: number; bytes: number; listings: number } | null>(null);
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    api<{ count: number; bytes: number; listings: number }>("/api/admin/archive/summary")
      .then((d) => live && setS(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [allowed]);
  if (!allowed || !s || !s.count) return null;
  return (
    <p className="fine" role="status">
      PC로 옮겨 보관할 수 있는 원본 {s.count}개 ({formatBytes(s.bytes)}, 매물 {s.listings}건) · <Link href="/admin/archive">원본 보관</Link>
    </p>
  );
}
