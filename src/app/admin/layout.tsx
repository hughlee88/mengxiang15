import type { Metadata } from "next";
import { Suspense } from "react";
import { t } from "@/i18n";
import { TrialBanner } from "@/components/shared/TrialBanner";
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
        {/* the customer manifest (src/app/manifest.ts) is linked on every page; staff screens are not the home-screen
            app, so Chrome's own install mini-infobar is suppressed here */}
        <script dangerouslySetInnerHTML={{ __html: "addEventListener('beforeinstallprompt',function(e){e.preventDefault()})" }} />
        <div className="app">{children}</div>
        <Suspense fallback={null}>
          <TrialBanner text={t("ko", "trial.banner")} />
        </Suspense>
      </body>
    </html>
  );
}
