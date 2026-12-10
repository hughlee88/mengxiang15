/**
 * Printed QR card copy (A6 PDF). Kept here — not in the UI dictionaries — because it is printed, and so the
 * zh-copy reviewer can check it in one place. No business numbers (fees, incentives) may appear on the card.
 */
export const QR_CARD_COPY = {
  /** headline above the QR code (zh-CN) */
  headlineZh: "扫码看济州月租房",
  /** second line (zh-CN) */
  sublineZh: "视频看房 · 中文服务",
  /** brand line */
  brand: "梦想15分钟",
  /**
   * label in front of the store name (zh-CN). 合作门店 (not 合作商家: 商家 is the customer 商家 tab = partner shops /
   * advertisers, a different thing — owner decision 2026-12-10)
   */
  storeLabelZh: "合作门店",
  /** small Korean line for the store owner / staff */
  noteKo: "제휴 매장 전용 QR — 다른 매장과 바꿔 붙이지 마세요",
  /** printed when no CJK font is installed on the server (ASCII only) */
  fallbackHeadline: "Scan for Jeju monthly rentals",
} as const;
