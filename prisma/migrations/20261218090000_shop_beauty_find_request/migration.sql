-- 2026-12-09 owner decisions (shop):
--  (1) new shop category 화장품·건강보조식품 / 护肤品·保健品 (`beauty`) between 생활용품 and SPECIAL OFFER — new items only
--      (cond = NEW, enforced by the server); its orders are counted as sales category BEAUTY
--  (2) customers may ask the platform to find a product for them: 帮我找 / 구해 주세요 (inquiry kind FIND_REQUEST,
--      ADMIN-only like SELL_REQUEST; optional photos reuse sell_request_photos / private/sell/)
--  (3) 제휴 문의 / 合作咨询 from the customer footer (inquiry kind PARTNERSHIP, ADMIN-only); its e-mail contact gets a
--      nullable column next to wechat_id / phone (personal data stays out of the details JSON)
-- Additive only: no existing row or value changes.
ALTER TYPE "ShopCategory" ADD VALUE IF NOT EXISTS 'beauty' AFTER 'living';
ALTER TYPE "SalesCategory" ADD VALUE IF NOT EXISTS 'BEAUTY' AFTER 'LIVING';
ALTER TYPE "InquiryKind" ADD VALUE IF NOT EXISTS 'FIND_REQUEST' AFTER 'SELL_REQUEST';
ALTER TYPE "InquiryKind" ADD VALUE IF NOT EXISTS 'PARTNERSHIP' AFTER 'FIND_REQUEST';
ALTER TABLE "inquiries" ADD COLUMN IF NOT EXISTS "email" TEXT;
