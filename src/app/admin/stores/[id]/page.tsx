import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { StoreDetail } from "@/components/admin/StoreDetail";

export const metadata: Metadata = { title: "매장 상세" };

async function DetailFor({ params, searchParams }: { params: PageProps<"/admin/stores/[id]">["params"]; searchParams: PageProps<"/admin/stores/[id]">["searchParams"] }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  return <StoreDetail id={id} isNew={sp.new === "1"} />;
}

/** /admin/stores/:id — ADMIN: edit, photo, QR PNG / PDF, store login accounts, numbers (incl. commerce) */
export default function StorePage({ params, searchParams }: PageProps<"/admin/stores/[id]">) {
  return (
    <StaffShell current="stores" need="store:manage">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <DetailFor params={params} searchParams={searchParams} />
      </Suspense>
    </StaffShell>
  );
}
