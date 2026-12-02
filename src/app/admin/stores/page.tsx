import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { StoreList } from "@/components/admin/StoreList";

export const metadata: Metadata = { title: "QR 매장" };

/** /admin/stores — ADMIN: QR 제휴 매장 등록·목록·QR 일괄 출력 */
export default function StoresPage() {
  return (
    <StaffShell current="stores" need="store:manage">
      <StoreList />
    </StaffShell>
  );
}
