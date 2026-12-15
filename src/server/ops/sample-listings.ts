/**
 * 샘플 매물 등록 (scripts/sample-listings.ts → image: node dist/sample-listings.js <dir>; workflow sample-listings.yml).
 *
 * Reads <dir>/manifest.json + the media files next to it and creates APPROVED rent/estate listings with a Korean
 * original and a published zh-CN translation, plus their media (already web-ready: ≤40s 720p mp4, ≤1600px jpg).
 * Every title carries "[샘플]" / "【样例】" so nobody mistakes assumed values for confirmed ones.
 *
 * - Media entries: { cat, file, ref? } — ref: true marks a 참고 이미지 (Media.isReference; customers see a small tag).
 * - Needs the first ADMIN (approvals are recorded as that ADMIN).
 * - Office: manifest.officeId or manifest.officeName (an existing ACTIVE office, name compared without spaces) or a fixed "[샘플] 제휴 공인중개사사무소" (id sample_office).
 * - Idempotent: fixed ids sample_<key>. An existing listing is skipped unless replace=true (then it is deleted with
 *   its media rows/i18n and created again — it gets a new listing number).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeAudit } from "../audit";
import type { Db, Prisma } from "../db";
import { ApiError } from "../errors";
import { nextListingNo } from "../listings/number";
import { probeBuffer } from "../media/probe";
import { makePhotoThumb } from "../media/thumb";
import { getStorage } from "../storage";
import { MEDIA_CATEGORIES, type MediaCategory } from "@/lib/listing-fields";
import { fieldSourcesFor } from "@/lib/translatable";

export const SAMPLE_PREFIX = "sample_";
const OFFICE_ID = `${SAMPLE_PREFIX}office`;
const MIME: Record<string, string> = { mp4: "video/mp4", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const MONEY = ["deposit", "rent", "sale", "mgmtFee", "extraFee", "penalty"] as const;
const TEXT = ["addr", "areaM2", "objType", "dealType", "mgmtItems", "floor", "direction", "moveIn", "parking"] as const;
const INTS = ["floorsTotal", "rooms", "baths", "minMonths", "maxPeople"] as const;

interface Text { title: string; desc: string; tags: string[] }
export interface SampleListing {
  key: string;
  sec: "rent" | "estate";
  ptype?: "apt" | "house" | "officetel" | "shop" | "accommodation" | "land";
  area: "nohyeong" | "yeon" | "gujeju" | "other";
  est?: Record<string, string | number>;
  ko: Text;
  zh: Text;
  zhFields?: Record<string, string>;
  legal: Record<string, string | number | boolean | null>;
  /** ref: true → 참고 이미지 (customers see a "reference image" tag on it) */
  media: { cat: MediaCategory; file: string; ref?: boolean }[];
}
export interface SampleManifest { officeId?: string; officeName?: string; listings: SampleListing[] }
export interface SampleResult { created: string[]; skipped: string[]; replaced: string[] }

function legalData(l: SampleListing["legal"]): Omit<Prisma.ListingUncheckedCreateInput, "sec" | "officeId" | "createdBy" | "listingNo"> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(l)) {
    if (v === null || v === "") continue;
    if ((MONEY as readonly string[]).includes(k)) out[k] = BigInt(Math.round(Number(v)));
    else if ((INTS as readonly string[]).includes(k)) out[k] = Math.round(Number(v));
    else if (k === "approvalDate") out[k] = new Date(String(v));
    else if (k === "extraOk") out[k] = Boolean(v);
    else if ((TEXT as readonly string[]).includes(k)) out[k] = String(v);
    else throw new ApiError(400, "SAMPLE_BAD_FIELD", `알 수 없는 항목: ${k}`);
  }
  return out as never;
}

export function validateManifest(m: unknown): SampleManifest {
  const man = m as SampleManifest;
  if (!man || !Array.isArray(man.listings) || man.listings.length === 0) throw new ApiError(400, "SAMPLE_MANIFEST", "manifest.json 에 listings 가 없습니다.");
  for (const s of man.listings) {
    if (!/^[A-Za-z0-9_-]{1,30}$/.test(s.key ?? "")) throw new ApiError(400, "SAMPLE_MANIFEST", `key 형식 오류: ${s.key}`);
    if (!s.ko?.title || !s.zh?.title) throw new ApiError(400, "SAMPLE_MANIFEST", `${s.key}: ko/zh 제목이 필요합니다.`);
    if (!s.ko.title.includes("[샘플]") || !s.zh.title.includes("【样例】")) throw new ApiError(400, "SAMPLE_MANIFEST", `${s.key}: 제목에 [샘플] / 【样例】 표시가 필요합니다.`);
    const count: Record<string, number> = {};
    for (const m of s.media ?? []) {
      const def = MEDIA_CATEGORIES[m.cat];
      if (!def) throw new ApiError(400, "SAMPLE_MANIFEST", `${s.key}: 알 수 없는 사진 칸 ${m.cat}`);
      if (m.ref !== undefined && typeof m.ref !== "boolean") throw new ApiError(400, "SAMPLE_MANIFEST", `${s.key}: ref 는 true / false 만 쓸 수 있습니다: ${m.file}`);
      if (path.basename(m.file) !== m.file) throw new ApiError(400, "SAMPLE_MANIFEST", `${s.key}: 파일 이름에 경로를 넣을 수 없습니다: ${m.file}`);
      const ext = path.extname(m.file).slice(1).toLowerCase();
      if ((def.kind === "video") !== (ext === "mp4")) throw new ApiError(400, "SAMPLE_MANIFEST", `${s.key}: ${m.cat} 칸에 맞지 않는 파일 ${m.file}`);
      count[m.cat] = (count[m.cat] ?? 0) + 1;
      if (count[m.cat] > def.max) throw new ApiError(400, "SAMPLE_MANIFEST", `${s.key}: ${m.cat} 칸은 최대 ${def.max}개`);
    }
    legalData(s.legal ?? {});
  }
  return man;
}

export async function importSampleListings(db: Db, opts: { dir: string; replace?: boolean; log?: (s: string) => void }): Promise<SampleResult> {
  const log = opts.log ?? (() => {});
  const man = validateManifest(JSON.parse(await readFile(path.join(opts.dir, "manifest.json"), "utf8")));
  const admin = await db.user.findFirst({ where: { role: "ADMIN", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new ApiError(400, "ADMIN_REQUIRED", "운영자 계정이 없습니다. 먼저 Admin create 로 운영자를 만드세요.");
  const actor = { id: admin.id, role: "ADMIN" as const };
  const storage = getStorage();
  const res: SampleResult = { created: [], skipped: [], replaced: [] };

  let officeId = man.officeId ?? OFFICE_ID;
  if (!man.officeId && man.officeName?.trim()) {
    const want = man.officeName.replace(/\s+/g, "");
    const all = await db.brokerOffice.findMany({ where: { active: true }, select: { id: true, name: true } });
    const norm = (n: string) => n.replace(/\s+/g, "");
    let hit = all.filter((o) => norm(o.name) === want);
    // "제주도프로공인중개사" also finds "제주도프로공인중개사사무소" — only when exactly one office starts with it
    if (!hit.length) hit = all.filter((o) => norm(o.name).startsWith(want));
    if (hit.length !== 1) throw new ApiError(400, "SAMPLE_OFFICE", hit.length ? "지정한 이름의 사무소가 여러 개입니다. officeId 로 지정하세요." : "지정한 이름의 사무소(사용 중)가 없습니다. 관리자 화면의 사무소 이름을 확인하세요.");
    officeId = hit[0]!.id;
    log("게시 사무소: 등록된 사무소로 지정");
  } else if (man.officeId) {
    if (!(await db.brokerOffice.findUnique({ where: { id: man.officeId }, select: { id: true } }))) throw new ApiError(400, "SAMPLE_OFFICE", `사무소 ${man.officeId} 가 없습니다.`);
  } else if (!(await db.brokerOffice.findUnique({ where: { id: OFFICE_ID }, select: { id: true } }))) {
    await db.brokerOffice.create({ data: { id: OFFICE_ID, name: "[샘플] 제휴 공인중개사사무소", addr: "제주시 (확인 중)", tel: "", regNo: "확인 중", brokerName: "확인 중" } });
    await db.officeI18n.create({ data: { officeId: OFFICE_ID, lang: "zh_CN", name: "【样例】合作公认中介事务所", addr: "济州市（确认中）", brokerName: "确认中", source: "human", reviewStatus: "published", reviewedBy: admin.id, reviewedAt: new Date() } });
    res.created.push("샘플 중개사무소");
    officeId = OFFICE_ID;
  }

  for (const s of man.listings) {
    const id = `${SAMPLE_PREFIX}${s.key}`;
    if (await db.listing.findUnique({ where: { id }, select: { id: true } })) {
      if (!opts.replace) {
        res.skipped.push(`${s.key} (이미 있음)`);
        continue;
      }
      await db.listing.delete({ where: { id } });
      res.replaced.push(s.key);
    }
    const legal = legalData(s.legal);
    const now = new Date();
    const l = await db.listing.create({
      data: {
        ...legal, id, listingNo: await nextListingNo(db, s.sec), sec: s.sec, ptype: s.ptype ?? null, est: s.est ?? undefined, area: s.area, officeId,
        status: "approved", createdBy: admin.id, updatedBy: admin.id, submittedAt: now, approvedAt: now, approvedBy: admin.id, firstApprovedAt: now,
      },
    });
    await db.listingI18n.create({ data: { listingId: id, lang: "ko", ...s.ko, source: "original", reviewStatus: "draft", updatedBy: admin.id } });
    const zhFields = s.zhFields ?? {};
    await db.listingI18n.create({
      data: {
        listingId: id, lang: "zh_CN", ...s.zh, fields: zhFields, source: "human",
        fieldSources: fieldSourcesFor({ sec: s.sec, ptype: s.ptype ?? null, legal: legal as never, est: s.est ?? {} }, Object.keys(zhFields)),
        reviewStatus: "published", reviewedBy: admin.id, reviewedAt: now, updatedBy: admin.id,
      },
    });
    const sortByCat: Record<string, number> = {};
    for (const [k, m] of s.media.entries()) {
      const mediaId = `${id}_m${k}`;
      const ext = path.extname(m.file).slice(1).toLowerCase();
      const key = `listings/${id}/${mediaId}.${ext}`;
      const bytes = new Uint8Array(await readFile(path.join(opts.dir, m.file)));
      await storage.put(key, bytes, MIME[ext] ?? "application/octet-stream");
      const video = ext === "mp4";
      const probe = await probeBuffer(bytes, ext);
      let thumbKey: string | null = null;
      if (!video) {
        const t = await makePhotoThumb(bytes, ext);
        if (t) {
          thumbKey = `listings/${id}/${mediaId}-t.jpg`;
          await storage.put(thumbKey, t, "image/jpeg");
        }
      }
      const sort = (sortByCat[m.cat] = (sortByCat[m.cat] ?? -1) + 1);
      await db.media.create({
        data: {
          id: mediaId, listingId: id, ownerType: "LISTING", ownerId: id, category: m.cat, kind: video ? "video" : "photo", storageKey: key, thumbKey,
          mime: MIME[ext] ?? "image/jpeg", sizeBytes: bytes.byteLength, durationSec: video && probe?.durationSec != null ? Math.ceil(probe.durationSec) : null,
          width: probe?.width ?? null, height: probe?.height ?? null, processStatus: "ready", isReference: m.ref === true, sort, uploadedBy: admin.id,
        },
      });
    }
    await writeAudit(db, { actor, action: "sample.listing", targetType: "listing", targetId: id, after: { listingNo: l.listingNo, via: "sample:listings" } });
    res.created.push(`${l.listingNo} ${s.ko.title}`);
  }
  // listings moved to a real office: drop the placeholder "[샘플]" office once nothing refers to it any more
  if (officeId !== OFFICE_ID) {
    const ph = await db.brokerOffice.findUnique({ where: { id: OFFICE_ID }, select: { _count: { select: { listings: true, users: true, inquiries: true } } } });
    if (ph && ph._count.listings + ph._count.users + ph._count.inquiries === 0) {
      await db.brokerOffice.delete({ where: { id: OFFICE_ID } });
      log("쓰지 않는 [샘플] 중개사무소를 지웠습니다.");
    }
  }
  log(`샘플 매물: 새로 ${res.created.length}건, 다시 만듦 ${res.replaced.length}건, 그대로 둠 ${res.skipped.length}건`);
  return res;
}
