/** Staff client fetch helper. API shape: 2xx { data } · error { error: { code, message, details } } */
export class ApiErr extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (json !== undefined) headers.set("content-type", "application/json");
  let r: Response;
  try {
    r = await fetch(path, { ...rest, headers, body: json !== undefined ? JSON.stringify(json) : rest.body, credentials: "same-origin" });
  } catch {
    throw new ApiErr(0, "NETWORK", "서버에 연결할 수 없습니다. 네트워크를 확인하세요.");
  }
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    const e = j?.error;
    throw new ApiErr(r.status, e?.code ?? "UNKNOWN", e?.message ?? `요청이 실패했습니다 (${r.status}).`, e?.details);
  }
  return j?.data as T;
}

export interface Me {
  id: string;
  role: "ADMIN" | "BROKER" | "INTERPRETER" | "STORE" | "AGENCY" | "ADVERTISER" | "SELLER" | "CUSTOMER";
  name: string | null;
  email: string | null;
  officeId: string | null;
  storeId?: string | null;
  agencyId?: string | null;
  partnerId?: string | null;
  permissions: string[];
}
