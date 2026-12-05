/**
 * DB 백업 내려받기 (ADMIN, /admin/archive): streams `pg_dump -Fc` of the app database to the operator's PC.
 *
 *  - the dump contains ALL personal data → pii_access_logs row + audit on every download; the UI tells the operator to
 *    keep the file encrypted
 *  - rate limit: one started backup per 10 minutes (whole platform), reserved under an advisory lock; a backup that
 *    fails before sending any byte releases its slot ("db.backup.failed")
 *  - pg_dump binary: PG_DUMP_PATH (default "pg_dump" on PATH). Missing → 501 PG_DUMP_MISSING (the production image needs
 *    the PostgreSQL client of the server's major version or newer)
 *  - credentials go to pg_dump through PG* environment variables (never on the command line / in process lists)
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { writeAudit, logPiiAccess } from "../audit";
import { ApiError, forbidden } from "../errors";
import { getDb } from "../db";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";

export const DB_BACKUP_INTERVAL_MS = 10 * 60_000;
const LOCK_KEY = 0x6d313562; // "m15b"
const KST_OFFSET_MS = 9 * 3_600_000;

export function pgDumpPath(): string {
  return process.env.PG_DUMP_PATH?.trim() || "pg_dump";
}

/** m15-db-YYYYMMDD-HHmm.dump (KST) */
export function backupFilename(now = new Date()): string {
  const k = new Date(now.getTime() + KST_OFFSET_MS).toISOString();
  return `m15-db-${k.slice(0, 4)}${k.slice(5, 7)}${k.slice(8, 10)}-${k.slice(11, 13)}${k.slice(14, 16)}.dump`;
}

/** DATABASE_URL → libpq environment (Prisma-only query params such as schema / connection_limit are dropped) */
export function pgEnvFromUrl(url: string): Record<string, string> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ApiError(500, "DB_URL_INVALID", "DATABASE_URL 형식이 올바르지 않습니다.");
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") throw new ApiError(500, "DB_URL_INVALID", "DATABASE_URL이 PostgreSQL 주소가 아닙니다.");
  const env: Record<string, string> = {
    PGHOST: decodeURIComponent(u.hostname || "localhost"),
    PGPORT: u.port || "5432",
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  const ssl = u.searchParams.get("sslmode");
  if (ssl) env.PGSSLMODE = ssl;
  for (const [q, e] of [["sslrootcert", "PGSSLROOTCERT"], ["sslcert", "PGSSLCERT"], ["sslkey", "PGSSLKEY"]] as const) {
    const v = u.searchParams.get(q);
    if (v) env[e] = v;
  }
  const host = u.searchParams.get("host");
  if (host) env.PGHOST = host; // unix socket directory
  return env;
}

/** runs `pg_dump --version`; null when the binary cannot be started */
export async function pgDumpVersion(bin = pgDumpPath()): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    let p: ChildProcessWithoutNullStreams;
    try {
      p = spawn(bin, ["--version"], { stdio: "pipe" });
    } catch {
      return resolve(null);
    }
    p.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    p.on("error", () => resolve(null));
    p.on("close", (code) => resolve(code === 0 ? out.trim() : null));
  });
}

const MISSING_MSG =
  "서버에 pg_dump(PostgreSQL 클라이언트)가 없어 DB 백업을 만들 수 없습니다. 운영 이미지에 DB 서버와 같거나 높은 버전의 postgresql-client를 설치해야 합니다(개발 담당에게 전달).";

/**
 * Reserves the 10-minute slot (advisory lock → recent "db.backup.download" rows minus failed ones) and writes the
 * audit + PII log. Returns the reservation id (audit targetId).
 */
async function reserveSlot(actor: Actor, dbName: string, ip: string, now: Date): Promise<string> {
  const db = getDb();
  const reservation = `dbb_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;
    const since = new Date(now.getTime() - DB_BACKUP_INTERVAL_MS);
    const recent = await tx.auditLog.findMany({ where: { action: "db.backup.download", at: { gt: since } }, select: { targetId: true, at: true }, orderBy: { at: "desc" } });
    if (recent.length) {
      const failed = await tx.auditLog.findMany({ where: { action: "db.backup.failed", targetId: { in: recent.map((r) => r.targetId) } }, select: { targetId: true } });
      const bad = new Set(failed.map((f) => f.targetId));
      const live = recent.find((r) => !bad.has(r.targetId));
      if (live) {
        const retryAfterSec = Math.max(1, Math.ceil((live.at.getTime() + DB_BACKUP_INTERVAL_MS - now.getTime()) / 1000));
        throw new ApiError(429, "DB_BACKUP_RATE_LIMIT", `DB 백업은 10분에 한 번만 내려받을 수 있습니다. ${Math.ceil(retryAfterSec / 60)}분 뒤에 다시 시도하세요.`, { retryAfterSec });
      }
    }
    await writeAudit(tx, { actor, action: "db.backup.download", targetType: "database", targetId: reservation, after: { database: dbName, format: "custom" }, ip });
    await logPiiAccess(tx, { actor, targetType: "database", targetId: dbName, fields: ["all"], purpose: "db_backup_download", ip });
  });
  return reservation;
}

async function releaseSlot(actor: Actor, reservation: string, reason: string, ip: string) {
  await writeAudit(getDb(), { actor, action: "db.backup.failed", targetType: "database", targetId: reservation, after: { reason: reason.slice(0, 500) }, ip }).catch(() => {});
}

/** pg_dump stderr → short Korean reason (no connection details) */
function explain(stderr: string): string {
  if (/server version mismatch/i.test(stderr)) return "pg_dump 버전이 DB 서버보다 낮습니다. 운영 이미지의 postgresql-client 버전을 올려야 합니다.";
  if (/password authentication failed|authentication/i.test(stderr)) return "pg_dump가 DB에 로그인하지 못했습니다(DATABASE_URL 확인).";
  if (/could not connect|connection to server/i.test(stderr)) return "pg_dump가 DB 서버에 연결하지 못했습니다.";
  if (/permission denied/i.test(stderr)) return "DB 계정 권한이 부족해 백업할 수 없습니다.";
  return "pg_dump 실행에 실패했습니다.";
}

export interface DbBackupStream {
  filename: string;
  stream: ReadableStream<Uint8Array>;
}

/**
 * POST /api/admin/db-backup → { filename, stream }. Waits for pg_dump's first bytes before returning so connection /
 * version errors become a JSON error (502) instead of a broken file.
 */
export async function startDbBackup(actor: Actor, ip: string, opts: { databaseUrl?: string; now?: Date } = {}): Promise<DbBackupStream> {
  if (!can(actor.role, "db:backup")) throw forbidden();
  const now = opts.now ?? new Date();
  const url = opts.databaseUrl ?? process.env.DATABASE_URL ?? "";
  const pgEnv = pgEnvFromUrl(url);
  const bin = pgDumpPath();
  if (!(await pgDumpVersion(bin))) throw new ApiError(501, "PG_DUMP_MISSING", MISSING_MSG, { binary: bin });
  const reservation = await reserveSlot(actor, pgEnv.PGDATABASE ?? "", ip, now);

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(bin, ["--format=custom", "--no-password", "--no-owner", "--no-privileges"], {
      stdio: "pipe",
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C", ...pgEnv } as unknown as NodeJS.ProcessEnv,
    });
  } catch (e) {
    await releaseSlot(actor, reservation, e instanceof Error ? e.message : String(e), ip);
    throw new ApiError(501, "PG_DUMP_MISSING", MISSING_MSG, { binary: bin });
  }
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => {
    if (stderr.length < 8000) stderr += d.toString("utf8");
  });
  const exited = new Promise<number | null>((resolve) => {
    child.on("close", (code) => resolve(code));
    child.on("error", () => resolve(-1));
  });

  // first chunk (or early exit)
  const first = await new Promise<Buffer | null>((resolve) => {
    const onData = (d: Buffer) => {
      cleanup();
      child.stdout.pause();
      resolve(d);
    };
    const onEnd = () => {
      cleanup();
      resolve(null);
    };
    const cleanup = () => {
      child.stdout.off("data", onData);
      child.stdout.off("end", onEnd);
      child.off("error", onEnd);
    };
    child.stdout.on("data", onData);
    child.stdout.on("end", onEnd);
    child.on("error", onEnd);
  });
  if (!first) {
    const code = await exited;
    console.error("[db-backup] pg_dump failed before output, exit", code, stderr.slice(0, 2000));
    await releaseSlot(actor, reservation, `exit ${code}: ${explain(stderr)}`, ip);
    throw new ApiError(502, "DB_BACKUP_FAILED", explain(stderr), { exitCode: code });
  }

  let bytes = 0;
  const stdout = child.stdout;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      bytes += first.length;
      controller.enqueue(new Uint8Array(first.buffer, first.byteOffset, first.byteLength));
      stdout.on("data", (d: Buffer) => {
        bytes += d.length;
        try {
          controller.enqueue(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
        } catch {
          return; // cancelled
        }
        if ((controller.desiredSize ?? 1) <= 0) stdout.pause();
      });
      exited.then(async (code) => {
        if (code === 0) {
          await writeAudit(getDb(), { actor, action: "db.backup.completed", targetType: "database", targetId: reservation, after: { bytes }, ip }).catch(() => {});
          try {
            controller.close();
          } catch {
            /* cancelled */
          }
        } else {
          console.error("[db-backup] pg_dump failed mid-stream, exit", code, stderr.slice(0, 2000));
          await writeAudit(getDb(), { actor, action: "db.backup.incomplete", targetType: "database", targetId: reservation, after: { exitCode: code, bytes, reason: explain(stderr) }, ip }).catch(() => {});
          try {
            controller.error(new Error("pg_dump failed"));
          } catch {
            /* cancelled */
          }
        }
      });
    },
    pull() {
      stdout.resume();
    },
    cancel() {
      child.kill("SIGTERM");
    },
  });
  return { filename: backupFilename(now), stream };
}
