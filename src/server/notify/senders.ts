/**
 * Delivery adapters. Selected by env (never by the browser):
 *   EMAIL_DRIVER = dev | ncp | none     KAKAO_DRIVER = dev | ncp | none
 * Default: dev outside production, none in production (rows wait as PENDING until a driver is configured).
 *  - dev: writes one JSON file per message into <STORAGE_DIR>/outbox/ (nothing leaves the machine)
 *  - ncp: Naver Cloud Platform (Seoul) — Cloud Outbound Mailer (email) and SENS 알림톡 (Kakao). STUB: not implemented yet
 *         (`available` = false, so nothing is claimed). Env names it will use are listed below; values go in .env only.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export interface OutMessage {
  id: string;
  channel: "EMAIL" | "KAKAO";
  address: string;
  template: string;
  /** Kakao: template code + variables + rendered text; Email: subject + text */
  subject?: string;
  text: string;
  variables: Record<string, unknown>;
}

export interface Sender {
  readonly name: string;
  /** false → do not claim rows of this channel (no provider configured) */
  readonly available: boolean;
  send(m: OutMessage): Promise<{ messageId: string | null }>;
}

export function outboxDir(): string {
  return path.resolve(process.env.STORAGE_DIR ?? "./storage", "outbox");
}

/** dev: JSON file per message ("eml-like") */
export class DevOutboxSender implements Sender {
  readonly available = true;
  constructor(readonly name: string) {}
  async send(m: OutMessage) {
    const dir = outboxDir();
    await mkdir(dir, { recursive: true });
    const file = `${new Date().toISOString().replace(/[:.]/g, "-")}_${m.channel}_${m.id}.json`;
    await writeFile(path.join(dir, file), JSON.stringify({ ...m, provider: this.name, at: new Date().toISOString() }, null, 2));
    return { messageId: file };
  }
}

export class DisabledSender implements Sender {
  readonly available = false;
  readonly name = "none";
  async send(): Promise<{ messageId: string | null }> {
    throw new Error("NO_PROVIDER");
  }
}

/**
 * TODO(W5): NCP Cloud Outbound Mailer — POST https://mail.apigw.ntruss.com/api/v1/mails (Seoul), HMAC signature headers
 * (x-ncp-apigw-timestamp, x-ncp-iam-access-key, x-ncp-apigw-signature-v2).
 * env: NCP_ACCESS_KEY, NCP_SECRET_KEY, NCP_MAILER_SENDER_ADDRESS, NCP_MAILER_SENDER_NAME
 */
export class NcpMailerSender implements Sender {
  readonly name = "ncp-mailer";
  readonly available = false;
  async send(): Promise<{ messageId: string | null }> {
    throw new Error("NCP_MAILER_NOT_IMPLEMENTED");
  }
}

/**
 * TODO(W5): NCP SENS 알림톡 — POST https://sens.apigw.ntruss.com/alimtalk/v2/services/{serviceId}/messages with
 * {plusFriendId, templateCode, messages:[{to, content}]}; `content` must equal the approved template text with variables filled.
 * env: NCP_ACCESS_KEY, NCP_SECRET_KEY, NCP_SENS_ALIMTALK_SERVICE_ID, NCP_KAKAO_CHANNEL_ID (plusFriendId, e.g. @mengxiang15)
 */
export class NcpAlimtalkSender implements Sender {
  readonly name = "ncp-sens-alimtalk";
  readonly available = false;
  async send(): Promise<{ messageId: string | null }> {
    throw new Error("NCP_SENS_NOT_IMPLEMENTED");
  }
}

function pick(driver: string | undefined, channel: "EMAIL" | "KAKAO"): Sender {
  const d = driver ?? (process.env.NODE_ENV === "production" ? "none" : "dev");
  if (d === "dev") {
    if (process.env.NODE_ENV === "production") return new DisabledSender(); // dev outbox is refused in production
    return new DevOutboxSender(channel === "EMAIL" ? "dev-email" : "dev-kakao");
  }
  if (d === "ncp") return channel === "EMAIL" ? new NcpMailerSender() : new NcpAlimtalkSender();
  return new DisabledSender();
}

export interface Senders {
  EMAIL: Sender;
  KAKAO: Sender;
}

export function getSenders(): Senders {
  return { EMAIL: pick(process.env.EMAIL_DRIVER, "EMAIL"), KAKAO: pick(process.env.KAKAO_DRIVER, "KAKAO") };
}
