"use client";

import Link from "next/link";
import { formatWon } from "@/lib/money";
import { todoItems } from "./nav";
import { useMe, useOpsTodo } from "./StaffShell";

/**
 * /admin top (ADMIN only): 오늘 할 일 — count + link per kind of waiting work (승인 대기, 미응답 문의, 계약 확인 대기,
 * 광고료 미수, 여행사 수수료 미납, 지급할 정산). Counts come from StaffShell's single GET /api/admin/todo (also the menu badges).
 */
export function AdminTodo() {
  const me = useMe();
  const { todo, failed } = useOpsTodo();
  if (me.role !== "ADMIN") return null;
  const items = todo ? todoItems(todo).filter((i) => i.count > 0) : [];
  return (
    <section className="todo" aria-labelledby="todo-h">
      <h2 id="todo-h">오늘 할 일</h2>
      {!todo ? (
        <p className="fine" role="status">{failed ? "할 일을 불러오지 못했습니다." : "불러오는 중…"}</p>
      ) : items.length === 0 ? (
        <p className="fine" role="status">할 일 없음</p>
      ) : (
        <ul role="list">
          {items.map((i) => (
            <li key={i.key}>
              <Link href={i.href}>
                <span>{i.label}</span>
                <b>{i.count}건</b>
                {(i.amount || i.note) && (
                  <span className="fine">
                    {i.amount ? formatWon(i.amount) : ""}
                    {i.amount && i.note ? " · " : ""}
                    {i.note ?? ""}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
