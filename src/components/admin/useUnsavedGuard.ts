"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * Protects unsaved editor input (listing editor, content editor):
 *  - closing / reloading the browser page → the browser's own "leave site?" prompt;
 *  - moving to another screen inside the app (menu, 목록, 자료 올리기 …) → "저장하고 이동할까요?":
 *    OK saves first and moves only when the save succeeded; Cancel stays.
 * `save` is read at click time (latest form values); it returns true when everything is saved.
 */
export function useUnsavedGuard(dirty: boolean, save: () => Promise<boolean>) {
  const router = useRouter();
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.search === window.location.search)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!window.confirm("입력한 내용을 아직 저장하지 않았습니다.\n\n[확인] 저장하고 이동합니다.\n[취소] 이 화면에 머뭅니다.")) return;
      void saveRef.current().then((saved) => {
        if (saved) router.push(to.pathname + to.search + to.hash);
      });
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, router]);
}
