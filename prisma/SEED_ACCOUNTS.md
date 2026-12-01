# Seed accounts (DEV ONLY)

`npm run db:seed` refuses to run when `NODE_ENV=production`. These credentials exist only in local/dev
databases. Never create them on the production server.

| Role | Login | Secret | Links |
|---|---|---|---|
| ADMIN (플랫폼 운영자) | admin@m15.local | `m15-dev-2026!` | — |
| BROKER (대표) | broker1@m15.local | `m15-dev-2026!` | office `seed_office_1` |
| BROKER (직원) | broker2@m15.local | `m15-dev-2026!` | office `seed_office_1` |
| INTERPRETER | interp1@m15.local | `m15-dev-2026!` | — |
| INTERPRETER | interp2@m15.local | `m15-dev-2026!` | — |
| STORE (QR 매장 사장님) | store1@m15.local | `m15-dev-2026!` | store `seed_store_1` (code `S0001`) |
| SELLER (중고 판매자) | seller1@m15.local | `m15-dev-2026!` | owns shop item `seed_shop_1` |
| CUSTOMER | wechatId `demo_wechat_01` | PIN `2580` | — |

Staff log in at `POST /api/auth/login` (email + password); customers at `POST /api/auth/customer/login`
(wechatId + PIN, wechatId is case-insensitive).

Seeded data
- Broker office `seed_office_1` (5 legal office fields filled with KOREAN sample values + published zh-CN office translation)
- Listings: raw free-text legal values (addr, mgmtItems, floor, moveIn, parking) are Korean; each listing has a ko original row (draft) and a zh-CN row whose `fields` hold the translations (published for approved listings)
- Rental listings `seed_r1`–`seed_r4`: approved, zh-CN text published, media copied from `demo/media` into `./storage`
- `seed_r5_pending`: pending, 사용승인일·방향 missing → approval is blocked (LEGAL_INCOMPLETE)
- Shop item `seed_shop_1` (draft, 120,000원, seller1): its fee split v1 is copied from the SHOP template on seed
  (`initProductFeeSplitFromTemplate`) — use it to try `GET /api/products/SHOP_ITEM/seed_shop_1/fee-split` as
  ADMIN / seller1 (read-only) / store1 (403)
- Business settings come from the `initial_settings` migration, not the seed. Revenue-split values are NOT settings:
  the `revenue_split_flexible` migration inserts them as DATA (HANDOFF 3.6):
  - party types `pt_broker` 공인중개사(OFFICE) · `pt_platform` 플랫폼(PLATFORM) · `pt_store` QR매장(ATTRIBUTED_STORE) ·
    `pt_interpreter` 통역원(ASSIGNED_INTERPRETER) · `pt_supplier` 판매자·여행사·광고주(PRODUCT_SUPPLIER)
  - fee rule version 1: 임대 임차인 측 4000/4000/600/1400bp, 임대인 측 6000/4000bp, 매매 비어 있음(SALE_RULES_MISSING 경고),
    상담 10,000원 · 최소 보장 10,000원 · 상담만 진행 건 지급, 원 단위 절사, 나머지 → 플랫폼
  - bracket table of v1: one EXAMPLE row only (주택 임대차 5천만~1억, 0.4%, 한도 30만 원, note "조례 확인 필요") — the
    full table must be confirmed against the 제주특별자치도 중개보수 조례 and entered as a NEW version before W4 settlement
  - commerce templates v1: SHOP / TRAVEL = 플랫폼 1000bp(부가세 별도) + QR매장 0bp, AD = empty
  - rule versions are immutable (DB triggers): change them through the admin API, which creates new versions

Re-running the seed resets the seed listings/media and the seed users' passwords, lockouts and status. The seed shop
item's fee split is only created once (existing versions are immutable and kept).
