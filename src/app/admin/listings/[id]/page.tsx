import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { ListingEditor } from "@/components/admin/ListingEditor";

export const metadata: Metadata = { title: "매물 수정" };

async function EditorFor({ params }: { params: PageProps<"/admin/listings/[id]">["params"] }) {
  const { id } = await params;
  return <ListingEditor id={id} />;
}

export default function AdminListingPage({ params }: PageProps<"/admin/listings/[id]">) {
  return (
    <StaffShell current="editor">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <EditorFor params={params} />
      </Suspense>
    </StaffShell>
  );
}
