/**
 * 운영 준비 점검 (`npm run check:ready` → scripts/check-ready.ts, image: node dist/check-ready.js).
 * Reports, in Korean, what is missing before the app can be used on an EMPTY production database after
 * `prisma migrate deploy` (+ `admin:create`): DB / migrations, initial data that must come from migrations (settings,
 * fee rule versions, party types, commerce fee templates, feature flags), the first ADMIN, APP_ORIGIN, IP_HASH_SECRET,
 * storage, ffmpeg/ffprobe, CJK font, email / 알림톡 drivers, translator, Kakao address → point key and the TRIAL_MODE state.
 *
 * Levels: fail = the app (or a core function) does not work → exit code 1; warn = works with a limitation; ok; info.
 * Env-only checks are pure (take `env`) so they are unit-tested; the rest touch the DB / filesystem / binaries.
 */
import { constants as FS } from "node:fs";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Db } from "../db";
import { runTool } from "../media/ffmpeg";
import { resolveDriver, type DriverState } from "../notify/senders";
import { loadCjkFont } from "../qr/font";
import { getSetting, SETTING_KEYS } from "../settings";
import { isConfigured, type BusinessInfoSetting } from "@/lib/business-info";
import { FEATURE_FLAG_KEYS, FEATURE_FLAGS } from "@/lib/feature-flags";
import { translatorState } from "../translate";
import { geocodingEnabled } from "../geo/geocode";
import { isProductionEnv, isTrialMode, trialModeIgnored } from "../trial";

type Env = Record<string, string | undefined>;
export type Level = "ok" | "warn" | "fail" | "info";
export interface Check {
  id: string;
  level: Level;
  title: string;
  detail: string;
}

const c = (id: string, level: Level, title: string, detail: string): Check => ({ id, level, title, detail });

// ───────────────────────────── env only (pure) ─────────────────────────────

export function modeCheck(env: Env): Check {
  if (isTrialMode(env))
    return c("mode", "info", "실행 모드: 시험 운영 (NODE_ENV=production, TRIAL_MODE=1)", "보안(Secure) 쿠키 꺼짐 · 개발용 발송함/번역 허용 · 화면에 '시험 운영 중' 배너 · 검색 노출 차단. 실제 운영에서는 TRIAL_MODE 를 지우세요.");
  if (trialModeIgnored(env))
    return c("mode", "warn", "TRIAL_MODE 가 적용되지 않음", `TRIAL_MODE=${env.TRIAL_MODE} — NODE_ENV=production 이고 값이 정확히 1 일 때만 적용됩니다.`);
  if (isProductionEnv(env)) return c("mode", "info", "실행 모드: 운영 (NODE_ENV=production)", "Secure 쿠키, 개발용 발송함·번역 거부.");
  return c("mode", "warn", `실행 모드: 개발 (NODE_ENV=${env.NODE_ENV ?? "(없음)"})`, "운영·시험 운영에서는 NODE_ENV=production 으로 실행하세요.");
}

export function databaseUrlCheck(env: Env): Check {
  if (!env.DATABASE_URL?.trim()) return c("database_url", "fail", "DATABASE_URL 없음", "PostgreSQL 연결 주소를 설정하세요.");
  return c("database_url", "ok", "DATABASE_URL 설정됨", "");
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);

export function appOriginCheck(env: Env): Check {
  const raw = env.APP_ORIGIN?.trim();
  const prod = isProductionEnv(env);
  if (!raw) return c("app_origin", prod ? "fail" : "warn", "APP_ORIGIN 없음", "고객이 접속하는 주소를 넣으세요 (QR 링크·알림 링크·출처 검사에 쓰임). 예: https://mengxiang15.com");
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return c("app_origin", "fail", "APP_ORIGIN 형식 오류", `${raw} 는 올바른 주소가 아닙니다. 예: https://mengxiang15.com`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return c("app_origin", "fail", "APP_ORIGIN 형식 오류", "http:// 또는 https:// 로 시작해야 합니다.");
  if (prod && !isTrialMode(env) && u.protocol !== "https:")
    return c("app_origin", "fail", "APP_ORIGIN 이 https 가 아님", `${u.origin} — 운영에서는 Secure 쿠키를 쓰므로 http 로는 로그인이 되지 않습니다. (시험 운영이면 TRIAL_MODE=1)`);
  if (isTrialMode(env) && LOCAL_HOSTS.has(u.hostname))
    return c("app_origin", "warn", `APP_ORIGIN=${u.origin}`, "이 PC에서만 열립니다. 같은 Wi-Fi의 휴대폰으로 QR을 찍어 보려면 PC의 IP 주소로 바꾸세요. 예: http://192.168.0.10:3000");
  return c("app_origin", "ok", `APP_ORIGIN=${u.origin}`, "");
}

export function ipHashSecretCheck(env: Env): Check {
  const s = env.IP_HASH_SECRET ?? "";
  const strict = isProductionEnv(env) && !isTrialMode(env);
  if (!s || s === "CHANGE_ME")
    return c("ip_hash_secret", strict ? "fail" : "warn", "IP_HASH_SECRET 이 설정되지 않음", "방문자 IP 해시가 기록되지 않습니다. 만들기: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"");
  if (s.length < 32) return c("ip_hash_secret", strict ? "fail" : "warn", "IP_HASH_SECRET 이 너무 짧음", `${s.length}자 — 32자 이상(무작위 32바이트 hex = 64자)을 쓰세요.`);
  return c("ip_hash_secret", "ok", "IP_HASH_SECRET 설정됨", "");
}

const CHANNEL_KO = { EMAIL: "이메일", KAKAO: "알림톡" } as const;

export function driverCheck(channel: "EMAIL" | "KAKAO", env: Env): Check {
  const raw = channel === "EMAIL" ? env.EMAIL_DRIVER : env.KAKAO_DRIVER;
  const v = channel === "EMAIL" ? "EMAIL_DRIVER" : "KAKAO_DRIVER";
  const d: DriverState = resolveDriver(raw, env);
  const id = `driver_${channel.toLowerCase()}`;
  const name = CHANNEL_KO[channel];
  switch (d) {
    case "dev":
      return c(id, isProductionEnv(env) ? "info" : "ok", `${name}: 개발용 발송함 (${v}=dev)`, "실제로 보내지 않고 저장소 outbox 폴더에 기록합니다. 운영자 화면 /admin/outbox 에서 볼 수 있습니다.");
    case "dev-refused":
      return c(id, "fail", `${name}: ${v}=dev 는 운영에서 거부됨`, "실제 운영에서는 쓸 수 없습니다 (시험 운영 TRIAL_MODE=1 일 때만). ncp 로 바꾸거나 지우세요.");
    case "ncp":
      return c(id, "warn", `${name}: 네이버 클라우드 (${v}=ncp)`, "발송 연결이 아직 구현되지 않아 알림이 '대기'로 쌓입니다 (W5).");
    default:
      return c(id, "warn", `${name}: 발송 안 함 (${v}=${raw?.trim() || "없음"})`, "알림이 '대기' 상태로 쌓이고 나가지 않습니다. 시험 운영이면 TRIAL_MODE=1 과 함께 dev 를 쓰세요.");
  }
}

export function translatorCheck(env: Env, autoTranslateFlag: boolean | null): Check {
  const s = translatorState(env);
  const flag = autoTranslateFlag === null ? "" : ` · 기능 플래그 autoTranslate ${autoTranslateFlag ? "켜짐" : "꺼짐"}`;
  if (s === "claude")
    return autoTranslateFlag === false
      ? c("translator", "warn", "자동 번역: Claude 연결됨, 기능 플래그 autoTranslate 꺼짐", "관리자 화면 설정에서 자동 번역을 켜야 초안이 만들어집니다")
      : c("translator", "ok", "자동 번역: Claude API (TRANSLATOR=claude)", `중국어 초안을 만들고 통역원이 검수합니다${flag}`);
  if (s === "claude-no-key") return c("translator", "fail", "자동 번역: TRANSLATOR=claude 인데 ANTHROPIC_API_KEY 가 비어 있음", `Actions → Translator setup 으로 키를 넣으세요${flag}`);
  if (s === "dev")
    return c("translator", isProductionEnv(env) ? "info" : "ok", "자동 번역: 개발용 가짜 번역 (TRANSLATOR=dev)", `“[机器翻译] 원문” 형태의 초안을 만듭니다. 통역원 검수 흐름 시험용${flag}`);
  if (s === "dev-refused") return c("translator", "fail", "자동 번역: TRANSLATOR=dev 는 운영에서 거부됨", `시험 운영(TRIAL_MODE=1)에서만 쓸 수 있습니다${flag}`);
  if (s === "unimplemented") return c("translator", "warn", `자동 번역: ${env.TRANSLATOR} 는 아직 연결되지 않음`, `번역 초안이 만들어지지 않습니다. 통역원이 직접 입력합니다${flag}`);
  return c("translator", "warn", "자동 번역: 없음 (TRANSLATOR 미설정)", `번역 초안이 만들어지지 않습니다. 통역원이 직접 입력합니다${flag}`);
}

/** Kakao address → point (optional, owner decision 2026-12-12): without it the Chinese map apps get no automatic pin */
export function geocodeCheck(env: Env): Check {
  if (geocodingEnabled(env))
    return c("geocode", "ok", "카카오 주소→좌표 키 설정됨 (KAKAO_REST_API_KEY)", "직원이 좌표를 넣지 않은 매물·관광지·제휴 상점은 한국어 주소로 위치를 찾아 중국 지도 앱(高德·百度) 버튼을 보여 줍니다. 기존 항목은 작업자(worker)가 조금씩 채웁니다.");
  return c(
    "geocode",
    "warn",
    "카카오 주소→좌표 키 미설정: 중국 지도 앱 자동 위치 표시 불가, 주소 검색·복사로 대체",
    "직원이 '지도 좌표'를 직접 넣은 곳만 高德·百度 버튼이 나옵니다. 나머지는 네이버·카카오 주소 검색과 주소 복사 버튼만 보입니다. Actions → Kakao geocode setup 으로 KAKAO_REST_API_KEY 를 넣으세요.",
  );
}

export function storageDriverCheck(env: Env): Check | null {
  if ((env.STORAGE_DRIVER ?? "local") === "s3")
    return c("storage", "fail", "저장소: s3 (네이버 클라우드 Object Storage)", "s3 어댑터는 아직 구현되지 않았습니다 (W5). 지금은 STORAGE_DRIVER=local 을 쓰세요.");
  return null;
}

/**
 * 사업자 정보 (settings business.info): required on customer screens by 전자상거래법 (상호·대표자·사업자등록번호·주소·연락처 …)
 * and 개인정보 보호법 (보호책임자). Not entered → FAIL in production, WARN in trial / development.
 */
export function businessInfoCheck(value: BusinessInfoSetting | null, env: Env): Check {
  if (isConfigured(value)) {
    const missing = [!value.mailOrderRegNo && "통신판매업 신고번호", !value.hostingProvider && "호스팅 서비스 제공자"].filter(Boolean);
    return c("business_info", "ok", "사업자 정보 입력됨", missing.length ? `비어 있는 선택 항목: ${missing.join(", ")} — 해당되면 설정 > 사업자 정보에서 입력하세요.` : "");
  }
  const strict = isProductionEnv(env) && !isTrialMode(env);
  return c(
    "business_info",
    strict ? "fail" : "warn",
    "사업자 정보 미입력",
    "고객 화면 하단에 상호·대표자·사업자등록번호·주소·고객 연락처·개인정보 보호책임자가 표시되지 않습니다 (전자상거래법·개인정보 보호법 표시 의무). 관리 화면 설정 > 사업자 정보에서 입력하세요.",
  );
}

export function envChecks(env: Env): Check[] {
  return [modeCheck(env), databaseUrlCheck(env), appOriginCheck(env), ipHashSecretCheck(env), driverCheck("EMAIL", env), driverCheck("KAKAO", env)];
}

// ───────────────────────────── filesystem / binaries ─────────────────────────────

export async function storageCheck(env: Env): Promise<Check> {
  const s3 = storageDriverCheck(env);
  if (s3) return s3;
  const dir = path.resolve(env.STORAGE_DIR ?? "./storage");
  const probe = path.join(dir, `.ready-check-${process.pid}-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(probe, "ok");
    const back = await readFile(probe, "utf8");
    if (back !== "ok") throw new Error("read-back mismatch");
    return c("storage", "ok", `저장소 쓰기 가능: ${dir}`, "");
  } catch (e) {
    return c("storage", "fail", `저장소에 쓸 수 없음: ${dir}`, `STORAGE_DIR 폴더 권한·볼륨을 확인하세요 (${e instanceof Error ? e.message : e}).`);
  } finally {
    await rm(probe, { force: true }).catch(() => {});
  }
}

export async function mediaTmpCheck(env: Env): Promise<Check> {
  const dir = env.MEDIA_TMP_DIR?.trim() || os.tmpdir();
  const probe = path.join(dir, `.ready-check-${process.pid}-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(probe, "ok");
    return c("media_tmp", "ok", `미디어 작업 폴더 쓰기 가능: ${dir}`, "");
  } catch (e) {
    return c("media_tmp", "fail", `미디어 작업 폴더에 쓸 수 없음: ${dir}`, `MEDIA_TMP_DIR 권한을 확인하세요 (${e instanceof Error ? e.message : e}).`);
  } finally {
    await rm(probe, { force: true }).catch(() => {});
  }
}

async function onPath(bin: string): Promise<string | null> {
  const candidates = bin.includes("/") ? [bin] : (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, bin));
  for (const p of candidates) {
    try {
      await access(p, FS.X_OK);
      return p;
    } catch {
      // next
    }
  }
  return null;
}

async function toolVersion(id: string, bin: string, label: string): Promise<Check> {
  try {
    const out = await runTool(bin, ["-version"], { timeoutMs: 10_000, tool: label });
    return c(id, "ok", `${label} 있음`, out.split("\n")[0]?.trim() ?? "");
  } catch (e) {
    return c(id, "fail", `${label} 없음 (${bin})`, `동영상 변환·사진 썸네일이 동작하지 않습니다. ffmpeg 를 설치하거나 경로 변수를 확인하세요 (${e instanceof Error ? e.message : e}).`);
  }
}

export async function toolChecks(env: Env): Promise<Check[]> {
  const out = [
    await toolVersion("ffmpeg", env.FFMPEG_PATH ?? "ffmpeg", "ffmpeg"),
    await toolVersion("ffprobe", env.FFPROBE_PATH ?? "ffprobe", "ffprobe"),
  ];
  const heif = env.HEIF_CONVERT_PATH ?? "heif-convert";
  out.push(
    (await onPath(heif))
      ? c("heif", "ok", "heif-convert 있음", "아이폰 HEIC 사진 변환 가능")
      : c("heif", "warn", `heif-convert 없음 (${heif})`, "아이폰 HEIC 사진은 변환되지 않습니다 (JPEG·PNG·WebP 는 정상)."),
  );
  const font = await loadCjkFont();
  out.push(
    font
      ? c("cjk_font", "ok", "중국어·한글 글꼴 있음", font.path)
      : c("cjk_font", "fail", "중국어·한글 글꼴 없음", "QR 인쇄용 PDF에 중국어·한글이 빠집니다. fonts-wqy-microhei 를 설치하거나 PDF_CJK_FONT_PATH 를 설정하세요."),
  );
  return out;
}

// ───────────────────────────── database ─────────────────────────────

const REQUIRED_TEMPLATES = ["SHOP", "TRAVEL", "AD"] as const;
const KNOWN_FLAGS = FEATURE_FLAG_KEYS;

export async function dbChecks(db: Db, opts: { migrationsDir?: string | null; env?: Env } = {}): Promise<{ checks: Check[]; autoTranslate: boolean | null }> {
  const out: Check[] = [];
  try {
    await db.$queryRawUnsafe("SELECT 1");
  } catch (e) {
    return { checks: [c("db", "fail", "데이터베이스에 연결할 수 없음", e instanceof Error ? e.message.split("\n")[0]! : String(e))], autoTranslate: null };
  }
  out.push(c("db", "ok", "데이터베이스 연결됨", ""));

  // migrations
  let applied: { migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }[] = [];
  try {
    applied = await db.$queryRawUnsafe(`SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"`);
  } catch {
    out.push(c("migrations", "fail", "마이그레이션이 적용되지 않음", "npx prisma migrate deploy 를 먼저 실행하세요."));
    return { checks: out, autoTranslate: null };
  }
  const done = new Set(applied.filter((m) => m.finished_at && !m.rolled_back_at).map((m) => m.migration_name));
  const broken = applied.filter((m) => !m.finished_at && !m.rolled_back_at).map((m) => m.migration_name);
  let expected: string[] = [];
  if (opts.migrationsDir) {
    try {
      expected = (await readdir(opts.migrationsDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    } catch {
      expected = [];
    }
  }
  const missing = expected.filter((n) => !done.has(n));
  if (broken.length) out.push(c("migrations", "fail", "실패한 마이그레이션이 있음", `${broken.join(", ")} — 원인을 고친 뒤 prisma migrate resolve 로 정리하세요.`));
  else if (missing.length) out.push(c("migrations", "fail", `적용되지 않은 마이그레이션 ${missing.length}개`, `npx prisma migrate deploy 를 실행하세요. (${missing.slice(0, 3).join(", ")}${missing.length > 3 ? " …" : ""})`));
  else out.push(c("migrations", "ok", `마이그레이션 ${done.size}개 적용됨`, expected.length ? "" : "(마이그레이션 폴더를 찾지 못해 개수만 확인)"));

  try {
    // settings — no code defaults: every key must come from the migrations
    const bad: string[] = [];
    for (const k of SETTING_KEYS) {
      try {
        await getSetting(db, k);
      } catch {
        bad.push(k);
      }
    }
    out.push(bad.length ? c("settings", "fail", `설정값 ${bad.length}개 없음·오류`, bad.join(", ")) : c("settings", "ok", `설정값 ${SETTING_KEYS.length}개 있음`, ""));

    // fee rule versions (real estate) — v1 → latest come from migrations
    const now = new Date();
    const latest = await db.feeRuleVersion.findFirst({ where: { status: "ACTIVE", effectiveFrom: { lte: now } }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }], select: { version: true } });
    const versions = await db.feeRuleVersion.count();
    out.push(latest ? c("fee_rules", "ok", `부동산 요율·배분 규칙 ${versions}개 버전 (현재 v${latest.version})`, "") : c("fee_rules", "fail", "부동산 요율·배분 규칙 없음", "마이그레이션이 덜 적용되었습니다."));

    const parties = await db.partyType.count({ where: { active: true } });
    out.push(parties ? c("party_types", "ok", `배분 당사자 유형 ${parties}개 사용 중`, "") : c("party_types", "fail", "배분 당사자 유형 없음", "마이그레이션이 덜 적용되었습니다."));

    const tpl = await db.feeSplitTemplate.findMany({ where: { effectiveFrom: { lte: now } }, select: { category: true } });
    const have = new Set(tpl.map((t) => String(t.category)));
    const noTpl = REQUIRED_TEMPLATES.filter((k) => !have.has(k));
    out.push(noTpl.length ? c("fee_templates", "fail", "수수료 배분 기본 템플릿 없음", noTpl.join(", ")) : c("fee_templates", "ok", "수수료 배분 기본 템플릿 (쇼핑·여행·광고) 있음", ""));

    const flags = await db.featureFlag.findMany({ select: { key: true, enabled: true } });
    const fm = new Map(flags.map((f) => [f.key, f.enabled]));
    const noFlag = KNOWN_FLAGS.filter((k) => !fm.has(k));
    out.push(
      noFlag.length
        ? c("feature_flags", "warn", "기능 플래그 행 없음", `${noFlag.join(", ")} — 없으면 꺼진 것으로 봅니다.`)
        : c(
            "feature_flags",
            "info",
            "기능 켜기/끄기 상태",
            FEATURE_FLAGS.map((f) => `${f.title}(${f.key}) ${fm.get(f.key) ? "켜짐" : "꺼짐"}`).join(" · ") + " — 관리 화면 설정 > 기능 켜기/끄기에서 바꿉니다.",
          ),
    );

    let biz: BusinessInfoSetting | null = null;
    try {
      biz = await getSetting(db, "business.info");
    } catch {
      biz = null; // missing / invalid row is already reported by the settings check
    }
    out.push(businessInfoCheck(biz, opts.env ?? process.env));

    const admins = await db.user.count({ where: { role: "ADMIN", status: "ACTIVE" } });
    out.push(admins ? c("admin", "ok", `운영자 계정 ${admins}개`, "") : c("admin", "fail", "운영자(ADMIN) 계정 없음", "npm run admin:create (이미지 안에서는 node dist/admin-create.js) 로 첫 운영자를 만드세요."));

    return { checks: out, autoTranslate: fm.get("autoTranslate") ?? false };
  } catch (e) {
    out.push(c("db_data", "fail", "기본 데이터를 읽을 수 없음", `${e instanceof Error ? e.message.split("\n")[0] : e} — prisma migrate deploy 를 확인하세요.`));
    return { checks: out, autoTranslate: null };
  }
}

// ───────────────────────────── report ─────────────────────────────

const TAG: Record<Level, string> = { ok: "[통과]", warn: "[주의]", fail: "[실패]", info: "[정보]" };

export function formatReport(checks: Check[]): { text: string; fails: number; warns: number } {
  const fails = checks.filter((x) => x.level === "fail").length;
  const warns = checks.filter((x) => x.level === "warn").length;
  const oks = checks.filter((x) => x.level === "ok").length;
  const lines = ["梦想15分钟 운영 준비 점검", ""];
  for (const x of checks) lines.push(`${TAG[x.level]} ${x.title}${x.detail ? `\n        ${x.detail}` : ""}`);
  lines.push("", `결과: 실패 ${fails} · 주의 ${warns} · 통과 ${oks}`, fails ? "실패 항목을 고친 뒤 다시 점검하세요." : "필수 항목은 모두 갖춰졌습니다.");
  return { text: lines.join("\n"), fails, warns };
}

export async function runReadiness(db: Db | null, env: Env, opts: { migrationsDir?: string | null } = {}): Promise<Check[]> {
  const checks = envChecks(env);
  let autoTranslate: boolean | null = null;
  if (db) {
    const r = await dbChecks(db, { ...opts, env });
    checks.push(...r.checks);
    autoTranslate = r.autoTranslate;
  }
  checks.push(translatorCheck(env, autoTranslate));
  checks.push(geocodeCheck(env));
  checks.push(await storageCheck(env), await mediaTmpCheck(env), ...(await toolChecks(env)));
  return checks;
}
