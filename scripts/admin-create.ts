/**
 * 첫 운영자(ADMIN) 계정 만들기 — the production database starts EMPTY (no seed).
 *
 *   dev / host:    npm run admin:create [-- --force-additional]
 *   image:         node dist/admin-create.js [--force-additional]      (npm run build:scripts bundles it)
 *   compose:       docker compose run --rm -e ADMIN_EMAIL=… -e ADMIN_NAME=… -e ADMIN_PASSWORD=… app node dist/admin-create.js
 *
 * Input: ADMIN_EMAIL, ADMIN_NAME, ADMIN_PASSWORD (optional ADMIN_PHONE for 알림톡) from the environment; anything
 * missing is asked interactively when stdin is a terminal (password hidden, asked twice; the optional mobile number is
 * asked too unless ADMIN_PHONE is set — empty ADMIN_PHONE="" skips the question). Without a terminal, missing
 * values are an error.
 * Refuses when an ADMIN already exists (exit 3) unless --force-additional. Password policy = staff policy
 * (10–128 chars, letters + digits, not containing the email id). Writes audit log `user.bootstrap_admin`.
 * Works with NODE_ENV=production. Reads ./.env when present (existing environment variables win).
 *
 * Exit codes: 0 created · 1 error (input / DB) · 3 refused: an ADMIN already exists
 */
import { existsSync } from "node:fs";
import os from "node:os";
import { createInterface } from "node:readline/promises";
import { getDb } from "@/server/db";
import { ApiError } from "@/server/errors";
import { bootstrapAdmin, validateBootstrapInput } from "@/server/ops/admin-bootstrap";

if (existsSync(".env")) process.loadEnvFile(".env");

const HELP = `사용법: admin:create [--force-additional]
  환경 변수 ADMIN_EMAIL, ADMIN_NAME, ADMIN_PASSWORD (선택: ADMIN_PHONE) 로 첫 운영자 계정을 만듭니다.
  값이 없으면 터미널에서 물어봅니다 (비밀번호는 화면에 보이지 않음, 휴대폰 번호는 선택 — 알림톡 시험 발송용).
  운영자 계정이 이미 있으면 거절합니다. 그래도 하나 더 만들려면 --force-additional 을 붙이세요.
  비밀번호: 10~128자, 영문자와 숫자 포함, 이메일 아이디 포함 불가.`;

async function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** password without echo (raw mode; Enter ends, Backspace edits, Ctrl+C cancels) */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const finish = (err: Error | null) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
      if (err) reject(err);
      else resolve(buf);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(null);
        if (ch === "\u0003" || ch === "\u0004") return finish(new Error("취소했습니다."));
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else if (ch >= " ") buf += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  const unknown = args.filter((a) => a !== "--force-additional");
  if (unknown.length) {
    console.error(`알 수 없는 옵션: ${unknown.join(" ")}\n\n${HELP}`);
    return 1;
  }
  const forceAdditional = args.includes("--force-additional");
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL 이 설정되지 않았습니다.");
    return 1;
  }

  let email = process.env.ADMIN_EMAIL?.trim() ?? "";
  let name = process.env.ADMIN_NAME?.trim() ?? "";
  let password = process.env.ADMIN_PASSWORD ?? "";
  let phone = process.env.ADMIN_PHONE?.trim() || null;
  const tty = !!process.stdin.isTTY;
  const missing = [!email && "ADMIN_EMAIL", !name && "ADMIN_NAME", !password && "ADMIN_PASSWORD"].filter(Boolean);
  if (missing.length && !tty) {
    console.error(`필요한 값이 없습니다: ${missing.join(", ")}\n터미널에서 실행하거나 환경 변수로 넘겨 주세요.\n\n${HELP}`);
    return 1;
  }
  if (!email) email = await prompt("운영자 이메일: ");
  if (!name) name = await prompt("운영자 이름: ");
  // interactive run: also offer the optional mobile number (알림톡 test messages go to it). ADMIN_PHONE="" skips it.
  if (missing.length && process.env.ADMIN_PHONE === undefined) phone = (await prompt("휴대폰 번호 (선택, 알림톡 시험 발송용 · 없으면 Enter): ")) || null;
  if (!password) {
    password = await promptHidden("비밀번호 (10자 이상, 영문+숫자): ");
    // policy first, so a weak password is rejected before asking twice
    validateBootstrapInput({ email, name, password, phone });
    const again = await promptHidden("비밀번호 확인: ");
    if (again !== password) {
      console.error("두 비밀번호가 다릅니다. 처음부터 다시 실행하세요.");
      return 1;
    }
  }

  let operator: string | null = null;
  try {
    operator = `${os.userInfo().username}@${os.hostname()}`;
  } catch {
    operator = os.hostname();
  }
  const r = await bootstrapAdmin(getDb(), { email, name, password, phone }, { forceAdditional, via: "cli", operator });
  console.log(`운영자 계정을 만들었습니다: ${maskEmail(r.email)} (id ${r.id})${r.existingAdmins ? ` — 기존 운영자 ${r.existingAdmins}명에 추가` : ""}`);
  console.log("관리 화면 /admin/login 에서 로그인하세요.");
  if (process.env.ADMIN_PASSWORD) console.log("주의: ADMIN_PASSWORD 를 .env·셸 기록·compose 파일에서 지우세요.");
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e) => {
    if (e instanceof ApiError) {
      console.error(`거절: ${e.message} [${e.code}]`);
      process.exitCode = e.code === "ADMIN_EXISTS" ? 3 : 1;
    } else {
      console.error("오류:", e instanceof Error ? e.message : e);
      process.exitCode = 1;
    }
  })
  .finally(async () => {
    try {
      if (process.env.DATABASE_URL) await getDb().$disconnect();
    } catch {
      // ignore
    }
  });

/** Output may end up in public CI logs (GitHub Actions on a public repo): never print the full address. */
function maskEmail(email: string | null | undefined): string {
  if (!email) return "(이메일 없음)";
  const [user, domain] = email.split("@");
  return `${(user ?? "").slice(0, 2)}***@${domain ?? ""}`;
}
