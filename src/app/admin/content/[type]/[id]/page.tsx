import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { StaffShell } from "@/components/admin/StaffShell";
import { ContentEditor } from "@/components/admin/ContentEditor";
import { CONTENT_SLUGS_ALL, type ContentSlug } from "@/components/admin/labels";

export const metadata: Metadata = { title: "콘텐츠 수정" };

async function EditorFor({ params }: { params: PageProps<"/admin/content/[type]/[id]">["params"] }) {
  const { type, id } = await params;
  if (!(CONTENT_SLUGS_ALL as readonly string[]).includes(type) || !/^[\w-]{1,40}$/.test(id)) notFound();
  return <ContentEditor key={`${type}/${id}`} slug={type as ContentSlug} id={id} />;
}

/**
 * /admin/content/:type/:id (id "new" = create). Notification links point here:
 * /admin/content/{shop-items|travel-products|partners}/:id
 */
export default function ContentEditPage({ params }: PageProps<"/admin/content/[type]/[id]">) {
  return (
    <StaffShell current="content" need="content:read">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <EditorFor params={params} />
      </Suspense>
    </StaffShell>
  );
}
