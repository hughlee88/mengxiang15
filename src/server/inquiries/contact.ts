/**
 * What the customer is told right after an inquiry (owner decision 2026-12-13): the official WeChat ID (사업자 정보 →
 * 고객센터 위챗 ID; null when not entered), the usual first-contact time (= the reminder setting inquiry.reminder.minutes)
 * and, during the reminder quiet hours (KST 00:00–06:00), the hour from which staff will contact them.
 */
import { isConfigured } from "@/lib/business-info";
import { getBusinessInfoSetting } from "../business-info";
import { REMINDER_QUIET_KST, isReminderQuietHour } from "../notify/service";
import { getSetting } from "../settings";
import type { Db } from "../db";

export interface InquiryContactInfo {
  officialWechat: string | null;
  replyMinutes: number;
  /** KST hour from which contact starts when submitted at night; null in the daytime */
  nightUntil: number | null;
}

export async function inquiryContactInfo(db: Pick<Db, "setting">, now = new Date()): Promise<InquiryContactInfo> {
  const { value } = await getBusinessInfoSetting(db, now);
  return {
    officialWechat: isConfigured(value) ? (value.customerWechat ?? null) : null,
    replyMinutes: await getSetting(db, "inquiry.reminder.minutes", now),
    nightUntil: isReminderQuietHour(now) ? REMINDER_QUIET_KST.to : null,
  };
}
