import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { ContentHomeRedirect } from "@/components/admin/ContentPages";

export const metadata: Metadata = { title: "콘텐츠" };

/** /admin/content → the first content menu of the signed-in role */
export default function ContentHome() {
  return (
    <StaffShell current="content" need="content:read">
      <ContentHomeRedirect />
    </StaffShell>
  );
}
