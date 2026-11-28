import type { Metadata } from "next";
import "../globals.css";

export const metadata: Metadata = {
  title: { default: "관리자 · 梦想15分钟", template: "%s · 관리자" },
  robots: { index: false, follow: false },
};

/** Staff root layout — Korean only (ADMIN / BROKER / INTERPRETER). */
export default function AdminRootLayout({ children }: LayoutProps<"/admin">) {
  return (
    <html lang="ko">
      <body className="adm">
        <div className="app">{children}</div>
      </body>
    </html>
  );
}
