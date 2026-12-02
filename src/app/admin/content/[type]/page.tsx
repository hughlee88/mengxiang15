import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { StaffShell } from "@/components/admin/StaffShell";
import { ContentList } from "@/components/admin/ContentList";
import { CONTENT_SLUGS_ALL, type ContentSlug } from "@/components/admin/labels";

export const metadata: Metadata = { title: "콘텐츠" };

async function ListFor({ params }: { params: PageProps<"/admin/content/[type]">["params"] }) {
  const { type } = await params;
  if (!(CONTENT_SLUGS_ALL as readonly string[]).includes(type)) notFound();
  return <ContentList key={type} slug={type as ContentSlug} />;
}

/** /admin/content/{shop-items|tours|travel-products|partners} — list (status chips, search; suppliers: own items) */
export default function ContentListPage({ params }: PageProps<"/admin/content/[type]">) {
  return (
    <StaffShell current="content" need="content:read">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <ListFor params={params} />
      </Suspense>
    </StaffShell>
  );
}
