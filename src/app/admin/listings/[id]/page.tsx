import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { ListingEditor } from "@/components/admin/ListingEditor";

export const metadata: Metadata = { title: "매물 수정" };

async function EditorFor({ params, searchParams }: { params: PageProps<"/admin/listings/[id]">["params"]; searchParams: PageProps<"/admin/listings/[id]">["searchParams"] }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  return <ListingEditor id={id} justCreated={sp.new === "1"} />;
}

export default function AdminListingPage({ params, searchParams }: PageProps<"/admin/listings/[id]">) {
  return (
    <StaffShell current="editor">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <EditorFor params={params} searchParams={searchParams} />
      </Suspense>
    </StaffShell>
  );
}
