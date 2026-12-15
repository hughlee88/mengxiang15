-- 부동산(매매) 탭 유형: 숙박시설 (owner request 2026-12-15). Added only; placed after 상가 to match the schema order.
ALTER TYPE "PropertyType" ADD VALUE IF NOT EXISTS 'accommodation' AFTER 'shop';
