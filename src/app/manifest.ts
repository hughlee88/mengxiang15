import type { MetadataRoute } from "next";
import { t } from "@/i18n";

/**
 * Web app manifest → /manifest.webmanifest (customer "添加到桌面"). Icons are the header brand mark rendered to PNG
 * (public/icons/, regenerate from src/components/customer/Logo.tsx if the mark changes).
 * start_url "/": src/proxy.ts sends "/" to the language remembered in the m15_lang cookie (set by the install button,
 * so a Korean-page install opens /ko), else to the default /zh-CN. Colours: --bg (#fff) from globals.css — the top bar
 * colour, so the standalone status bar and splash screen blend in.
 */
export default function manifest(): MetadataRoute.Manifest {
  const name = t("zh-CN", "app.name");
  return {
    id: "/",
    name,
    short_name: name,
    description: t("zh-CN", "app.metaDesc"),
    lang: "zh-CN",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
