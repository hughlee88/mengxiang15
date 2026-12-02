/**
 * Very small bot filter for the own analytics (no third-party analytics). Crawlers, link-preview fetchers
 * (WeChat/Kakao/Slack… unfurlers) and headless tools are not counted as visits or QR scans.
 */
const BOT_RE =
  /bot\b|bot\/|crawl|spider|slurp|preview|facebookexternalhit|embedly|quora link|whatsapp|telegram|kakaotalk-scrap|yeti|daum|baidu|bytespider|sogou|360spider|yandex|headless|phantom|puppeteer|playwright|lighthouse|curl\/|wget\/|python-requests|python-urllib|go-http-client|okhttp|java\/|node-fetch|axios\/|undici|monitor|uptime|pingdom/i;

export function isBotUserAgent(ua: string | null | undefined): boolean {
  if (!ua || ua.length < 10) return true;
  return BOT_RE.test(ua);
}

/** Next.js / browser prefetches must not count as visits. */
export function isPrefetch(headers: Headers): boolean {
  const purpose = headers.get("purpose") ?? headers.get("sec-purpose") ?? "";
  return /prefetch|prerender/i.test(purpose) || headers.has("next-router-prefetch") || headers.get("x-middleware-prefetch") === "1";
}
