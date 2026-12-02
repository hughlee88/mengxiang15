import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { OrderCreate } from "@/components/admin/OrderCreate";

export const metadata: Metadata = { title: "주문 만들기" };

/** /admin/orders/new[?inquiryId=] — from a SHOP / TOUR inquiry or direct (ADMIN) */
export default function NewOrderPage() {
  return (
    <StaffShell current="orders" need="orders:manage">
      <OrderCreate />
    </StaffShell>
  );
}
