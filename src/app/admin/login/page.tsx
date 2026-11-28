import type { Metadata } from "next";
import { StaffLogin } from "@/components/admin/StaffLogin";

export const metadata: Metadata = { title: "로그인" };

export default function AdminLoginPage() {
  return <StaffLogin />;
}
