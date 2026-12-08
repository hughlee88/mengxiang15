-- 부동산 지역 구분에 '구제주' 추가 (노형동 · 연동 · 구제주 · 기타)
ALTER TYPE "RentArea" ADD VALUE IF NOT EXISTS 'gujeju' BEFORE 'other';
