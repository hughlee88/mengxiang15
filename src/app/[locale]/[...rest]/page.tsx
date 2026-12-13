import { notFound } from "next/navigation";

/** any unknown customer path (e.g. /zh-CN/travel, a mistyped link) → the localized 404 (src/app/[locale]/not-found.tsx), not Next's English default */
export default function UnknownPath() {
  notFound();
}
