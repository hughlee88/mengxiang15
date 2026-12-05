import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { ArchiveView } from "@/components/admin/ArchiveView";

export const metadata: Metadata = { title: "원본 보관" };

/** /admin/archive — ADMIN: raw originals → ZIP on the operator's PC → confirmed purge; DB backup download */
export default function ArchivePage() {
  return (
    <StaffShell current="archive" need="archive:manage">
      <ArchiveView />
    </StaffShell>
  );
}
