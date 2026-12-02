import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { OrderList } from "@/components/admin/OrderList";

export const metadata: Metadata = { title: "주문" };

/** /admin/orders — 쇼핑·여행 주문 목록 (ADMIN) */
export default function OrdersPage() {
  return (
    <StaffShell current="orders" need="orders:manage">
      <OrderList />
    </StaffShell>
  );
}
