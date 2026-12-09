-- Partner shop regions now cover all of Jeju (src/lib/content-fields.ts PARTNER_AREAS).
-- 노형동·연동 are in 신제주; any other old code is cleared so the operator picks a region on the next edit.
UPDATE "partners" SET "area" = 'new_jeju' WHERE "area" IN ('nohyeong', 'yeon');
UPDATE "partners" SET "area" = '' WHERE "area" NOT IN ('new_jeju', 'old_jeju', 'seogwipo', 'east', 'west', 'island');
