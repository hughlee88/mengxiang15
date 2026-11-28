import { NextResponse, connection } from "next/server";
import { getDb } from "@/server/db";

/** 배포 상태 확인용: 앱과 DB가 살아 있으면 200 */
export async function GET() {
  await connection();
  try {
    await getDb().$queryRaw`SELECT 1`;
    return NextResponse.json({ ok: true }, { headers: { "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
