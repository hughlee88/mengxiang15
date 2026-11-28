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
| CUSTOMER | wechatId `demo_wechat_01` | PIN `2580` | — |

Staff log in at `POST /api/auth/login` (email + password); customers at `POST /api/auth/customer/login`
(wechatId + PIN, wechatId is case-insensitive).

Seeded data
- Broker office `seed_office_1` (5 legal office fields filled with KOREAN sample values + published zh-CN office translation)
- Listings: raw free-text legal values (addr, mgmtItems, floor, moveIn, parking) are Korean; each listing has a ko original row (draft) and a zh-CN row whose `fields` hold the translations (published for approved listings)
- Rental listings `seed_r1`–`seed_r4`: approved, zh-CN text published, media copied from `demo/media` into `./storage`
- `seed_r5_pending`: pending, 사용승인일·방향 missing → approval is blocked (LEGAL_INCOMPLETE)
- Fee bracket table v1: one EXAMPLE row only (주택 임대차 5천만~1억, 0.4%, 한도 30만 원) — the full table must be
  confirmed against the 제주특별자치도 중개보수 조례 before W4 settlement
- Business settings come from the `initial_settings` migration, not the seed

Re-running the seed resets the seed listings/media and the seed users' passwords, lockouts and status.
