import type { Metadata } from "next";
import { ChangePassword } from "@/components/admin/ChangePassword";
import { StaffShell } from "@/components/admin/StaffShell";

export const metadata: Metadata = { title: "비밀번호 변경" };

/**
 * /admin/password — every staff role: change own password. Forced screen ("비밀번호를 바꿔 주세요") while the
 * password set by the operator has not been changed (StaffShell sends every other staff page here; the APIs answer 403).
 */
export default function PasswordPage() {
  return (
    <StaffShell current="password">
      <ChangePassword />
    </StaffShell>
  );
}
