-- 중개대상물 종류: 숙박시설 (owner request 2026-12-15). Added only; placed after 상가 to match the schema order.
ALTER TYPE "ObjType" ADD VALUE IF NOT EXISTS 'ACCOMMODATION' AFTER 'SHOP';
