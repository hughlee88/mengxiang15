import { NextResponse, connection, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { MoneyError } from "@/lib/money";
import type { SessionUser } from "./auth/session";
import { getSessionUser } from "./auth/session";
import { can, type Action } from "./rbac/permissions";
import { Prisma } from "./db";

export { ApiError, unauthorized, forbidden, notFound, badRequest } from "./errors";
import { ApiError, unauthorized, forbidden, badRequest } from "./errors";

/** JSON.stringify replacer: BigInt must be converted explicitly by serializers; this is a safety net. */
function replacer(_k: string, v: unknown) {
  if (typeof v === "bigint") {
    if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) throw new MoneyError("unsafe bigint in response");
    return Number(v);
  }
  return v;
}

export function json(data: unknown, init: ResponseInit = {}): NextResponse {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new NextResponse(JSON.stringify({ data }, replacer), { ...init, headers });
}

function errorResponse(e: ApiError): NextResponse {
  return new NextResponse(JSON.stringify({ error: { code: e.code, message: e.message, details: e.details } }, replacer), {
    status: e.status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** client IP. Behind the reverse proxy (Naver Cloud LB / nginx) the first X-Forwarded-For hop is used. */
export function clientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** CSRF defence in depth (cookies are SameSite=Lax): reject cross-origin mutating requests from browsers. */
function checkOrigin(req: NextRequest) {
  if (SAFE_METHODS.has(req.method)) return;
  const origin = req.headers.get("origin");
  if (!origin) return; // non-browser clients
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let ok = false;
  try {
    const o = new URL(origin);
    ok = o.host === host || (!!process.env.APP_ORIGIN && o.origin === new URL(process.env.APP_ORIGIN).origin);
  } catch {
    ok = false;
  }
  if (!ok) throw new ApiError(403, "BAD_ORIGIN", "허용되지 않은 출처입니다.");
}

export interface HandlerCtx<P extends Record<string, string> = Record<string, string>> {
  req: NextRequest;
  params: P;
  ip: string;
  ua: string | null;
  /** null only when auth: "optional"/"none" */
  user: SessionUser | null;
}

export interface AuthedCtx<P extends Record<string, string> = Record<string, string>> extends HandlerCtx<P> {
  user: SessionUser;
}

type RouteCtx = { params: Promise<Record<string, string | string[] | undefined>> };

interface Opts {
  /** permission required (checked server-side against the role table). Implies auth. */
  action?: Action;
  /**
   * Route stays usable while the user must still change an ADMIN-set password (user.mustChangePassword).
   * Only the change-password route sets this; /api/auth/me and /api/auth/logout are `open` routes and never gated.
   */
  allowPendingPasswordChange?: boolean;
  /** Route stays usable while a customer must still set a 6-digit PIN (user.mustChangePin). Only the PIN-change route. */
  allowPendingPinChange?: boolean;
}

/** 403 for every authenticated API while the ADMIN-set password has not been changed yet */
export const passwordChangeRequired = () =>
  new ApiError(403, "PASSWORD_CHANGE_REQUIRED", "운영자가 정한 비밀번호를 먼저 바꿔 주세요. 비밀번호를 바꾼 뒤에 쓸 수 있습니다.");

/** 403 for every authenticated customer API while the PIN predates the 6-digit rule */
export const pinChangeRequired = () =>
  new ApiError(403, "PIN_CHANGE_REQUIRED", "PIN을 숫자 6자리로 새로 정해야 계속 쓸 수 있습니다.");

function wrap<P extends Record<string, string>>(
  mode: "required" | "optional",
  opts: Opts,
  handler: (ctx: HandlerCtx<P>) => Promise<Response>,
) {
  return async (req: NextRequest, rctx: RouteCtx): Promise<Response> => {
    await connection(); // never prerender API handlers
    try {
      checkOrigin(req);
      const params = ((await rctx?.params) ?? {}) as P;
      const user = await getSessionUser(req);
      if (mode === "required" && !user) throw unauthorized();
      // first-login password change: every authenticated API except the change itself is closed (server-side gate)
      if (mode === "required" && user?.mustChangePassword && !opts.allowPendingPasswordChange) throw passwordChangeRequired();
      // customer PIN from before the 6-digit rule: every authenticated API except the PIN change is closed
      if (mode === "required" && user?.mustChangePin && !opts.allowPendingPinChange) throw pinChangeRequired();
      if (opts.action && (!user || !can(user.role, opts.action))) throw user ? forbidden() : unauthorized();
      return await handler({ req, params, ip: clientIp(req), ua: req.headers.get("user-agent"), user });
    } catch (e) {
      if (e instanceof ApiError) return errorResponse(e);
      if (e instanceof ZodError) return errorResponse(new ApiError(400, "VALIDATION", "입력값이 올바르지 않습니다.", e.issues));
      if (e instanceof MoneyError) return errorResponse(new ApiError(400, "INVALID_MONEY", e.message));
      if (e instanceof Prisma.PrismaClientKnownRequestError) {
        if (e.code === "P2002") return errorResponse(new ApiError(409, "CONFLICT", "이미 존재하는 값입니다."));
        if (e.code === "P2003") return errorResponse(new ApiError(409, "IN_USE", "다른 기록에서 참조하고 있어 처리할 수 없습니다."));
        if (e.code === "P2025") return errorResponse(new ApiError(404, "NOT_FOUND", "찾을 수 없습니다."));
        if (e.code === "P2034") return errorResponse(new ApiError(409, "RETRY", "동시에 처리된 요청이 있습니다. 다시 시도하세요."));
      }
      // Prisma validation errors print the query arguments (which can hold customer data) — log only their type.
      const detail = e instanceof Prisma.PrismaClientValidationError ? e.name : e instanceof Error ? (e.stack ?? `${e.name}: ${e.message}`) : String(e);
      console.error("[api] unhandled", req.method, req.nextUrl.pathname, detail);
      return errorResponse(new ApiError(500, "INTERNAL", "서버 오류가 발생했습니다."));
    }
  };
}

/** Authenticated route. `action` is checked with the RBAC table; ownership must still be checked in the handler. */
export function authed<P extends Record<string, string> = Record<string, string>>(
  opts: Opts,
  handler: (ctx: AuthedCtx<P>) => Promise<Response>,
) {
  return wrap<P>("required", opts, handler as (ctx: HandlerCtx<P>) => Promise<Response>);
}

/** Public route (user may be null). */
export function open<P extends Record<string, string> = Record<string, string>>(handler: (ctx: HandlerCtx<P>) => Promise<Response>) {
  return wrap<P>("optional", {}, handler);
}

export async function readJson(req: NextRequest): Promise<unknown> {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) throw badRequest("BAD_CONTENT_TYPE", "application/json 요청이어야 합니다.");
  try {
    return await req.json();
  } catch {
    throw badRequest("BAD_JSON", "JSON 형식이 올바르지 않습니다.");
  }
}
