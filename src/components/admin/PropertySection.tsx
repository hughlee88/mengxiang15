"use client";

import { useState } from "react";
import Link from "next/link";
import { storedPropertyDisplay, type PropertyAddressInput } from "@/lib/property-key";
import type { searchProperties } from "@/server/properties/service";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { STATUS_KO, fmtDateTime } from "./labels";
import type { StaffListing } from "./ListingEditor";

type SearchItem = Awaited<ReturnType<typeof searchProperties>>["items"][number];

/** form state of the 호실 address (strings; "" = empty) */
export interface PropertyForm {
  sido: string;
  sigungu: string;
  addrBase: string;
  buildingName: string;
  dong: string;
  ho: string;
  /** existing unit picked from the search — sent as propertyId while the fields are unchanged since the pick */
  pickedId: string | null;
}

export const PROPERTY_KEYS = ["sido", "sigungu", "addrBase", "buildingName", "dong", "ho"] as const;

export function propertyFormOf(p: StaffListing["property"]): PropertyForm {
  return {
    sido: p?.sido ?? "",
    sigungu: p?.sigungu ?? "",
    addrBase: p?.addrBase ?? "",
    buildingName: p?.buildingName ?? "",
    dong: p?.dong ?? "",
    ho: p?.ho ?? "",
    pickedId: null,
  };
}

const sameFields = (a: PropertyForm, b: PropertyForm) => PROPERTY_KEYS.every((k) => a[k].trim() === b[k].trim());

/**
 * PATCH part for the 호실 link: undefined = unchanged. Throws a Korean message when the address is incomplete.
 *  - picked from the search (any later edit of a field drops the pick) → { propertyId }
 *  - otherwise → { property: {...} } (server finds or creates the unit by its normalized key)
 */
export function propertyPatch(form: PropertyForm, init: PropertyForm, currentId: string | null): Record<string, unknown> | undefined {
  if (form.pickedId) return form.pickedId === currentId ? undefined : { propertyId: form.pickedId };
  if (sameFields(form, init)) return undefined;
  if (!PROPERTY_KEYS.some((k) => form[k].trim())) return undefined; // clearing the unit is not offered here
  if (!form.addrBase.trim()) throw new Error("호실 주소: 기본 주소(지번 또는 도로명)를 입력하세요.");
  const t = (s: string) => s.trim() || null;
  return {
    property: {
      sido: t(form.sido),
      sigungu: t(form.sigungu),
      addrBase: form.addrBase.trim(),
      buildingName: t(form.buildingName),
      dong: t(form.dong),
      ho: t(form.ho),
    },
  };
}

/** "P-00012 · 제주시 노형동 900-1 모드니하우스 601호" link to the unit history */
export function PropertyBadge({ p, canOpen }: { p: NonNullable<StaffListing["property"]>; canOpen: boolean }) {
  const text = (
    <>
      <span className="lnocol" translate="no">{p.propertyNo}</span> <span>{p.display}</span>
    </>
  );
  return canOpen ? (
    <Link className="mini" href={`/admin/properties/${p.id}`} aria-label={`호실 ${p.propertyNo} 이력 보기`}>
      <span>호실 {text}</span>
    </Link>
  ) : (
    <span className="bd">호실 {text}</span>
  );
}

/**
 * 호실(물건) 주소: structured address of the physical unit (BROKER / ADMIN). Units are shared by all offices; saving
 * links the listing to the unit (found or created by the server) so earlier listings of the unit / building can be
 * imported. Search finds existing units (GET /api/properties?q=).
 */
export function PropertySection({
  l, form, setForm, editable, canOpen, onSave, saving,
}: {
  l: StaffListing;
  form: PropertyForm;
  setForm: (f: PropertyForm | ((f: PropertyForm) => PropertyForm)) => void;
  editable: boolean;
  canOpen: boolean;
  onSave: () => void;
  saving: boolean;
}) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<SearchItem[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [searching, setSearching] = useState(false);
  const p = l.property;
  const preview = storedPropertyDisplay(form as PropertyAddressInput);
  const pickedItem = res?.find((x) => x.id === form.pickedId) ?? null;

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    const text = q.trim() || [form.addrBase, form.buildingName].filter((s) => s.trim()).join(" ");
    if (!text) {
      setErr(new Error("검색어(주소·건물명·호 또는 P-번호)를 입력하세요."));
      return;
    }
    setErr(null);
    setSearching(true);
    try {
      const d = await api<{ items: SearchItem[] }>(`/api/properties?q=${encodeURIComponent(text)}`);
      setRes(d.items);
    } catch (e2) {
      setErr(e2);
    }
    setSearching(false);
  }

  function pick(it: SearchItem) {
    setForm({ sido: it.sido ?? "", sigungu: it.sigungu ?? "", addrBase: it.addrBase, buildingName: it.buildingName, dong: it.dong ?? "", ho: it.ho ?? "", pickedId: it.id });
  }

  const field = (k: (typeof PROPERTY_KEYS)[number], label: string, ph: string, max: number) => (
    <label htmlFor={`pr-${k}`} key={k}>
      {label}
      <input id={`pr-${k}`} value={form[k]} maxLength={max} placeholder={ph} disabled={!editable} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value, pickedId: null }))} />
    </label>
  );

  return (
    <section className="asec" aria-labelledby="s-prop">
      <h2 id="s-prop">호실(물건) 주소 <span className="lock">플랫폼·중개사 · 내부용</span></h2>
      {p ? (
        <div className="acts-row" style={{ marginBottom: 8 }}>
          <PropertyBadge p={p} canOpen={canOpen} />
          {p.isMaster && <span className="bd approved">★ 이 매물이 호실 대표 자료</span>}
        </div>
      ) : (
        <p className="fine" style={{ marginTop: 0 }}>
          아직 호실이 지정되지 않았습니다. 주소를 입력해 저장하면 같은 호실·같은 건물의 이전 매물 자료(사진·영상, 고정 법정 항목, 번역)를 불러올 수 있습니다.
        </p>
      )}
      <div className="grid2">
        {field("addrBase", "기본 주소 * (지번 또는 도로명)", "예: 노형동 925-1", 200)}
        {field("buildingName", "건물명", "예: 모드니하우스", 100)}
        {field("dong", "동 (단지일 때)", "예: 101", 20)}
        {field("ho", "호 *", "예: 201", 20)}
        {field("sido", "시·도 (선택)", "예: 제주특별자치도", 30)}
        {field("sigungu", "시·군·구 (선택)", "예: 제주시", 30)}
      </div>
      {preview && (
        <p className="fine" aria-live="polite">
          저장될 호실: <b>{preview}</b>
          {form.pickedId && pickedItem && <> · 기존 호실 <span className="lnocol" translate="no">{pickedItem.propertyNo}</span> 선택됨</>}
        </p>
      )}
      {editable && (
        <div className="acts-row">
          <button className="mini pri" onClick={onSave} disabled={saving}>{saving ? "저장 중…" : "호실 지정 저장"}</button>
          <span className="fine">아래에서 고친 다른 입력 내용도 함께 저장됩니다.</span>
        </div>
      )}
      <p className="fine">
        같은 주소·건물명·동·호는 모든 중개사무소에서 같은 호실로 인식합니다 (띄어쓰기, &lsquo;호&rsquo;·&lsquo;동&rsquo; 글자, 시·도와 시·군·구는 구분하지 않음). 지번 주소와 도로명 주소는 서로 다른 호실로 저장되니, 먼저 아래에서 기존 호실을 찾아 보세요. 호실 주소는 고객 화면에 표시되지 않습니다.
      </p>

      {editable && (
        <>
          <h3>기존 호실 찾기</h3>
          <form className="filters" role="search" onSubmit={search} style={{ marginBottom: 6 }}>
            <label htmlFor="pr-q" style={{ flex: "1 1 260px" }}>
              주소·건물명·호 또는 P-번호
              <input id="pr-q" type="search" value={q} maxLength={100} placeholder="예: 모드니하우스 601, 노형동 900-1, P-00001" onChange={(e) => setQ(e.target.value)} />
            </label>
            <button className="mini" type="submit" disabled={searching}>{searching ? "찾는 중…" : "호실 검색"}</button>
          </form>
          <ErrorBox error={err} />
          {res && res.length === 0 && <p className="fine" role="status">맞는 호실이 없습니다. 위에 주소를 입력해 저장하면 새 호실로 등록됩니다.</p>}
          {res && res.length > 0 && (
            <ul className="rawlist" aria-label="호실 검색 결과">
              {res.map((it) => (
                <li key={it.id} className="upcard" style={{ marginTop: 0, gridTemplateColumns: "64px minmax(0,1fr) auto", alignItems: "center" }}>
                  {it.coverThumbUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- own /api/media
                    <img className="rthumb" src={it.coverThumbUrl} alt={`${it.display} 대표 사진`} loading="lazy" />
                  ) : (
                    <span className="rthumb" aria-hidden="true">사진 없음</span>
                  )}
                  <div>
                    <div><span className="lnocol" translate="no">{it.propertyNo}</span> <b>{it.display}</b></div>
                    <div className="fine">
                      이전 매물 {it.listingCount}건
                      {it.lastListing && <> · 최근 {it.lastListing.listingNo} ({STATUS_KO[it.lastListing.status] ?? it.lastListing.status}, {it.lastListing.officeName}, {fmtDateTime(it.lastListing.date)})</>}
                      {it.building.unitCount > 1 && <> · 같은 건물 호실 {it.building.unitCount}개</>}
                    </div>
                  </div>
                  <span className="acts-row">
                    {it.id === p?.id ? (
                      <span className="bd approved">현재 호실</span>
                    ) : (
                      <button className="mini" aria-pressed={form.pickedId === it.id} onClick={() => pick(it)} aria-label={`${it.propertyNo} ${it.display} 선택`}>
                        {form.pickedId === it.id ? "선택됨" : "이 호실 선택"}
                      </button>
                    )}
                    {canOpen && <Link className="mini" href={`/admin/properties/${it.id}`} aria-label={`${it.propertyNo} 이력 보기`}>이력</Link>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {form.pickedId && <p className="fine" role="status">호실을 골랐습니다. &lsquo;호실 지정 저장&rsquo;을 눌러야 연결됩니다.</p>}
        </>
      )}
    </section>
  );
}
