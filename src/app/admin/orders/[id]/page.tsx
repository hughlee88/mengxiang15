import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { OrderDetail } from "@/components/admin/OrderDetail";

export const metadata: Metadata = { title: "주문 상세" };

async function DetailFor({ params }: { params: PageProps<"/admin/orders/[id]">["params"] }) {
  const { id } = await params;
  return <OrderDetail id={id} />;
}

/** /admin/orders/:id — 결제 확인 · 이행 · 종료 · 취소/환불 · 배분 (ADMIN) */
export default function OrderPage({ params }: PageProps<"/admin/orders/[id]">) {
  return (
    <StaffShell current="orders" need="orders:manage">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <DetailFor params={params} />
      </Suspense>
    </StaffShell>
  );
}
