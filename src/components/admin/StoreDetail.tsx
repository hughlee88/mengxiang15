"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import type { getStore } from "@/server/stores/service";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { STORE_STATUS_BD, STORE_STATUS_KO, fmtDateTime } from "./labels";
import { StoreForm, type StoreFields } from "./StoreForm";
import { StatsPanel } from "./StoreStats";

type Store = Awaited<ReturnType<typeof getStore>>;

const fieldsOf = (s: Store): StoreFields => ({
  name: s.name, nameZh: s.nameZh ?? "", nameEn: s.nameEn ?? "", addr: s.addr, ownerName: s.ownerName, phone: s.phone, bankName: s.bankName, bankAccount: s.bankAccount,
  accountHolder: s.accountHolder, bizRegNo: s.bizRegNo, industry: s.industry, memo: s.memo, status: s.status as StoreFields["status"],
});

/** 매장 상세 (ADMIN): edit, photo, QR preview + PNG / A6 PDF, STORE login accounts, numbers incl. commerce sales. */
export function StoreDetail({ id, isNew }: { id: string; isNew: boolean }) {
  const [s, setS] = useState<Store | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(isNew ? "매장을 등록했습니다. 아래에서 사진을 올리고 QR을 내려받으세요." : null);

  const load = useCallback(async () => {
    try {
      setS(await api<Store>(`/api/admin/stores/${id}`));
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e);
    }
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  if (loadErr) {
    return (
      <>
        <ErrorBox error={loadErr instanceof ApiErr && loadErr.status === 404 ? new Error("매장을 찾을 수 없습니다.") : loadErr} />
        <Link className="mini" href="/admin/stores">← 매장 목록</Link>
      </>
    );
  }
  if (!s) return <div className="empty" role="status">불러오는 중…</div>;

  return (
    <>
      <p style={{ margin: "0 0 10px" }}><Link className="mini" href="/admin/stores">← 매장 목록</Link></p>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>
        <span className="lnocol" translate="no">{s.code}</span> {s.name} <span className={`bd ${STORE_STATUS_BD[s.status] ?? ""}`}>{STORE_STATUS_KO[s.status] ?? s.status}</span>
      </h1>
      <p className="fine" style={{ marginTop: 0 }}>등록 {fmtDateTime(s.createdAt)} · 계좌·사업자 정보가 보이는 화면이라 열람 기록이 남습니다.</p>
      {ok && <p className="msg-ok" role="status">{ok}</p>}

      <div className="side">
        <section className="asec" aria-labelledby="s-qr">
          <h2 id="s-qr">QR 코드</h2>
          <div className="qrbox">
            {/* eslint-disable-next-line @next/next/no-img-element -- own admin QR route */}
            <img src={`${s.qrPngUrl}?size=256`} alt={`${s.code} ${s.name} QR 코드`} width={180} height={180} />
            <div>
              <p className="fine" style={{ margin: "0 0 4px" }}>QR 주소</p>
              <code translate="no" style={{ overflowWrap: "anywhere" }}>{s.qrTarget}</code>
              <div className="acts-row" style={{ marginTop: 10 }}>
                <a className="mini pri" href={`${s.qrPngUrl}?size=1024&download=1`} download={`qr-${s.code}.png`}>PNG 내려받기</a>
                <a className="mini" href={s.qrPdfUrl} download={`qr-${s.code}.pdf`}>인쇄용 PDF (A6)</a>
              </div>
              {s.status !== "ACTIVE" && <p className="missing">운영 중이 아닌 매장은 QR을 스캔해도 기록되지 않습니다.</p>}
            </div>
          </div>
        </section>
        <PhotoSection s={s} onChanged={(n, msg) => { setS(n); setOk(msg); }} />
      </div>

      <section className="asec" aria-labelledby="s-edit">
        <h2 id="s-edit">매장 정보</h2>
        <StoreForm
          key={s.updatedAt}
          initial={fieldsOf(s)}
          submitLabel="변경 저장"
          withReason
          onSubmit={async (b) => {
            setS(await api<Store>(`/api/admin/stores/${id}`, { method: "PATCH", json: b }));
            setOk("매장 정보를 저장했습니다.");
          }}
        />
      </section>

      <StoreUsers s={s} onCreated={async (msg) => { await load(); setOk(msg); }} />

      <section className="asec" aria-labelledby="s-stats">
        <h2 id="s-stats">실적</h2>
        <StatsPanel url={`/api/admin/stores/${id}/stats`} />
      </section>
    </>
  );
}

function PhotoSection({ s, onChanged }: { s: Store; onChanged: (s: Store, msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  async function upload(f: File | undefined) {
    if (!f) return;
    setErr(null);
    setBusy(true);
    const fd = new FormData();
    fd.set("file", f);
    try {
      onChanged(await api<Store>(`/api/admin/stores/${s.id}/photo`, { method: "PUT", body: fd }), "사진을 올렸습니다.");
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
    if (input.current) input.current.value = "";
  }
  async function remove() {
    if (!window.confirm("매장 사진을 삭제할까요?")) return;
    setBusy(true);
    try {
      onChanged(await api<Store>(`/api/admin/stores/${s.id}/photo`, { method: "DELETE" }), "사진을 삭제했습니다.");
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }
  return (
    <section className="asec" aria-labelledby="s-photo">
      <h2 id="s-photo">매장 사진</h2>
      <p className="fine" style={{ marginTop: 0 }}>고객이 여러 매장을 스캔했을 때 매장 선택 목록에 이 사진이 나옵니다. 간판이 보이는 사진이 좋습니다.</p>
      {s.photoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- own admin photo route
        <img src={`${s.photoUrl}?v=thumb&u=${encodeURIComponent(s.updatedAt)}`} alt={`${s.name} 매장 사진`} style={{ width: 160, height: 160, objectFit: "cover", borderRadius: 10, display: "block" }} />
      ) : (
        <p className="fine">사진 없음</p>
      )}
      <div className="acts-row" style={{ marginTop: 8 }}>
        <label className="upl" style={{ marginTop: 0 }}>
          {busy ? "올리는 중…" : s.photoUrl ? "사진 바꾸기" : "＋ 사진 올리기"}
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
        </label>
        {s.photoUrl && <button className="mini" disabled={busy} onClick={remove}>사진 삭제</button>}
      </div>
      <p className="fine">JPG·PNG·WebP, 15MB 이하</p>
      <ErrorBox error={err} />
    </section>
  );
}

function StoreUsers({ s, onCreated }: { s: Store; onCreated: (msg: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const body = {
      role: "STORE",
      storeId: s.id,
      email: String(fd.get("email") ?? "").trim(),
      name: String(fd.get("name") ?? "").trim(),
      password: String(fd.get("password") ?? ""),
      phone: String(fd.get("phone") ?? "").trim() || null,
    };
    if (!body.email || !body.name || !body.password) {
      setErr(new Error("이메일, 이름, 처음 비밀번호를 입력하세요."));
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      await api("/api/admin/users", { method: "POST", json: body });
      setOpen(false);
      await onCreated(`매장 계정 ${body.email}을 만들었습니다. 사장님께 이메일과 처음 비밀번호를 따로 전달하세요.`);
    } catch (e2) {
      setErr(e2);
    }
    setBusy(false);
  }
  return (
    <section className="asec" aria-labelledby="s-users">
      <h2 id="s-users">매장 로그인 계정</h2>
      <p className="fine" style={{ marginTop: 0 }}>사장님은 이 계정으로 /admin 에 로그인해 자기 매장 실적만 봅니다 (쇼핑·여행 실적은 보이지 않음).</p>
      {s.users.length ? (
        <ul className="hist">
          {s.users.map((u) => (
            <li key={u.id}>
              <b>{u.name}</b> <span translate="no">{u.email}</span> <span className="fine">· {u.status === "ACTIVE" ? "사용 중" : "비활성"} · 마지막 로그인 {u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "없음"}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="fine">연결된 계정이 없습니다.</p>
      )}
      {!open ? (
        <button className="mini" onClick={() => setOpen(true)}>＋ 매장 계정 만들기</button>
      ) : (
        <form className="f" onSubmit={submit} noValidate style={{ marginTop: 8 }}>
          <div className="grid2">
            <label>이메일 *<input name="email" type="email" autoComplete="off" maxLength={200} required /></label>
            <label>이름 *<input name="name" maxLength={60} required defaultValue={s.ownerName} /></label>
            <label>
              처음 비밀번호 *
              <input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={128} required aria-describedby="su-pw" />
              <span className="fine" id="su-pw">10자 이상</span>
            </label>
            <label>휴대폰 (알림용, 선택)<input name="phone" type="tel" maxLength={30} /></label>
          </div>
          <ErrorBox error={err} />
          <div className="acts-row">
            <button className="mini pri" type="submit" disabled={busy}>{busy ? "만드는 중…" : "계정 만들기"}</button>
            <button className="mini" type="button" onClick={() => setOpen(false)}>취소</button>
          </div>
        </form>
      )}
    </section>
  );
}
