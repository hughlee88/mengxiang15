import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { ListingList } from "@/components/admin/ListingList";
import { ArchiveHint } from "@/components/admin/ArchiveHint";
import { AdminTodo } from "@/components/admin/AdminTodo";

export const metadata: Metadata = { title: "매물 관리" };

/** /admin — ADMIN: 오늘 할 일 on top; everyone: 매물 관리 list */
export default function AdminHome() {
  return (
    <StaffShell current="listings">
      <AdminTodo />
      <ArchiveHint />
      <ListingList />
    </StaffShell>
  );
}
