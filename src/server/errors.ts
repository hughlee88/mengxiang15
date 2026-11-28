/**
 * API conventions
 *  success: 2xx  { data: ... }
 *  error:   4xx/5xx { error: { code: string, message: string, details?: unknown } }
 */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
    public details?: unknown,
  ) {
    super(message ?? code);
    this.name = "ApiError";
  }
}

export const unauthorized = () => new ApiError(401, "UNAUTHENTICATED", "로그인이 필요합니다.");
export const forbidden = (msg = "권한이 없습니다.", details?: unknown) => new ApiError(403, "FORBIDDEN", msg, details);
export const notFound = (msg = "찾을 수 없습니다.") => new ApiError(404, "NOT_FOUND", msg);
export const badRequest = (code: string, msg: string, details?: unknown) => new ApiError(400, code, msg, details);
export const conflict = (code: string, msg: string, details?: unknown) => new ApiError(409, code, msg, details);

