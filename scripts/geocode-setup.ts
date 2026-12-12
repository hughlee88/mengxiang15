/**
 * 카카오 주소→좌표 연결 확인 (Actions → Kakao geocode setup → deploy.sh kakao-geocode-setup).
 *
 *   image: node dist/geocode-setup.js
 *
 * 1. Checks that KAKAO_REST_API_KEY is set and makes one test lookup of a public address (제주특별자치도청).
 * 2. Prints how many listings / tours / partners still have no map point. The worker (runGeocodeBackfill) fills them
 *    a few per tick. Prints counts only (no addresses, no names).
 * Exit codes: 0 ok · 2 key missing · 3 test lookup failed (wrong key / 카카오맵 not enabled for the app / network).
 */
import { getDb } from "@/server/db";
import { geocodeKoreanAddress, geocodingEnabled } from "@/server/geo/geocode";
import { formatE6 } from "@/lib/geo";

/** public office address (not a customer / business record) */
const TEST_ADDRESS = "제주특별자치도 제주시 문연로 6";

async function main(): Promise<number> {
  if (!geocodingEnabled()) {
    console.error("KAKAO_REST_API_KEY 가 없습니다.");
    return 2;
  }
  const r = await geocodeKoreanAddress(TEST_ADDRESS);
  if (!r.ok) {
    console.error(`주소→좌표 시험 실패: ${r.reason}${r.status ? ` (HTTP ${r.status})` : ""}`);
    return 3;
  }
  console.log(`주소→좌표 시험: 제주특별자치도청 → ${formatE6(r.point.latE6)}, ${formatE6(r.point.lngE6)}`);
  const db = getDb();
  try {
    const where = { lat: null, coordsSource: null };
    const [l, t, p] = await Promise.all([db.listing.count({ where }), db.tour.count({ where }), db.partner.count({ where })]);
    console.log(`좌표 없는 항목: 매물 ${l} · 관광지 ${t} · 제휴 상점 ${p} — 작업자(worker)가 조금씩 채웁니다 (주소가 없는 항목은 제외).`);
  } finally {
    await db.$disconnect().catch(() => {});
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
