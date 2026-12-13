import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { LifeNewsAdmin } from "@/components/admin/LifeNewsAdmin";

export const metadata: Metadata = { title: "제주 생활 소식" };

/** /admin/life-news — ADMIN: 제주 생활 소식 (write · hide · delete) */
export default function LifeNewsPage() {
  return (
    <StaffShell current="lifenews" need="life_news:manage">
      <LifeNewsAdmin />
    </StaffShell>
  );
}
