import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { RawUpload } from "@/components/admin/RawUpload";

export const metadata: Metadata = { title: "자료 올리기" };

async function UploadFor({ searchParams }: { searchParams: PageProps<"/admin/upload">["searchParams"] }) {
  const sp = await searchParams;
  const no = typeof sp.no === "string" ? sp.no.slice(0, 20) : "";
  return <RawUpload initialNo={no} />;
}

/** /admin/upload[?no=R-00012] — BROKER (own office) / ADMIN: upload original videos, photos and documents of a listing. */
export default function AdminUploadPage({ searchParams }: PageProps<"/admin/upload">) {
  return (
    <StaffShell current="upload" need="listing:raw">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <UploadFor searchParams={searchParams} />
      </Suspense>
    </StaffShell>
  );
}
