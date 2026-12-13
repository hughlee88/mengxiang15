-- 제주 생활 소식 (owner decision 2026-12-13). Additive only.
CREATE TABLE "life_news" (
  "id" TEXT NOT NULL,
  "title_ko" TEXT NOT NULL,
  "body_ko" TEXT NOT NULL,
  "tags_ko" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "title_zh" TEXT NOT NULL DEFAULT '',
  "body_zh" TEXT NOT NULL DEFAULT '',
  "tags_zh" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "hidden" BOOLEAN NOT NULL DEFAULT false,
  "created_by" TEXT,
  "updated_by" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "life_news_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "life_news_body_len" CHECK (char_length("body_ko") <= 200 AND char_length("body_zh") <= 200),
  -- a visible post must have its Chinese version
  CONSTRAINT "life_news_visible_zh" CHECK ("hidden" OR (char_length("title_zh") > 0 AND char_length("body_zh") > 0))
);
CREATE INDEX "life_news_hidden_created_at_idx" ON "life_news"("hidden", "created_at");

-- Sample posts requested by the owner (general public information only; ADMIN can edit, hide or delete them).
INSERT INTO "life_news" ("id", "title_ko", "body_ko", "tags_ko", "title_zh", "body_zh", "tags_zh", "created_at", "updated_at") VALUES
  ('lifenews_sample_06', '쓰레기는 클린하우스에 나눠서',
   '제주에서는 생활쓰레기를 동네 클린하우스(공동 배출 장소)에 종류별로 나눠 버립니다. 품목마다 버리는 요일과 시간이 정해져 있으니 클린하우스 안내판을 확인하세요. 음식물 쓰레기는 전용 수거함에 버립니다.',
   ARRAY['생활','분리배출'], '垃圾请分类投放到“清洁屋”',
   '在济州，生活垃圾要分类投放到附近的“清洁屋”（Clean House，公共垃圾投放点）。不同种类的垃圾有规定的投放日期和时间，请查看清洁屋的告示牌。厨余垃圾请投入专用回收桶。',
   ARRAY['生活','垃圾分类'], '2026-12-13T01:00:00Z', '2026-12-13T01:00:00Z'),
  ('lifenews_sample_05', '태풍·폭설 때는 항공편부터 확인',
   '제주는 여름·가을 태풍이나 강풍, 겨울 폭설로 항공편과 배가 결항될 때가 있습니다. 공항에 가기 전에 항공사 앱이나 문자 안내로 운항 여부를 꼭 확인하고, 결항되면 항공사에 재예약을 문의하세요.',
   ARRAY['교통','날씨'], '台风、大雪天气请先确认航班',
   '济州在夏秋季台风、大风或冬季大雪时，航班和船舶可能停运。去机场前请务必通过航空公司App或短信确认是否正常运行；如遇取消，请联系航空公司改签。',
   ARRAY['交通','天气'], '2026-12-13T01:01:00Z', '2026-12-13T01:01:00Z'),
  ('lifenews_sample_04', '90일 넘게 머물면 외국인등록',
   '한국에 90일을 넘게 머무를 예정이면 입국한 날부터 90일 안에 출입국·외국인관서에서 외국인등록을 해야 합니다. 여권, 사진, 체류지 증명(임대차계약서 등)이 필요합니다. 자세한 서류는 1345에 먼저 물어보세요.',
   ARRAY['체류','외국인등록'], '停留超过90天须办理外国人登记',
   '计划在韩国停留超过90天的，须在入境之日起90天内到出入境·外国人管理机构办理外国人登记。需要护照、照片和居住地证明（如租房合同）等。具体材料请先拨打1345确认。',
   ARRAY['居留','外国人登记'], '2026-12-13T01:02:00Z', '2026-12-13T01:02:00Z'),
  ('lifenews_sample_03', '말이 안 통할 때는 1330',
   '한국관광공사 관광통역안내전화(☎1330)는 24시간 중국어로 길 찾기, 교통, 관광지 정보를 알려 줍니다. 식당이나 택시에서 말이 안 통할 때 3자 통화로 통역도 도와줍니다.',
   ARRAY['통역','관광'], '语言不通时请拨1330',
   '韩国观光公社旅游咨询热线（☎1330）24小时提供中文服务，可咨询路线、交通和景点信息。在餐厅或出租车上沟通不畅时，也可以通过三方通话帮忙翻译。',
   ARRAY['翻译','旅游'], '2026-12-13T01:03:00Z', '2026-12-13T01:03:00Z'),
  ('lifenews_sample_02', '체류·비자 문의는 1345',
   '외국인종합안내센터(☎1345)에서 체류 기간 연장, 외국인등록, 비자 문의를 중국어로 상담할 수 있습니다. 해외에서는 +82-1345로 걸면 됩니다. 방문 전에 필요한 서류를 꼭 확인하세요.',
   ARRAY['체류','비자'], '签证、居留咨询请拨1345',
   '外国人综合咨询中心（☎1345）提供中文咨询，可咨询延长居留、外国人登记、签证等事宜。在国外请拨打+82-1345。办理前请先确认所需材料。',
   ARRAY['居留','签证'], '2026-12-13T01:04:00Z', '2026-12-13T01:04:00Z'),
  ('lifenews_sample_01', '긴급할 때는 119·112',
   '화재·응급 환자는 119, 범죄·사고 신고는 112입니다. 한국어가 어려우면 전화 연결 후 ''Chinese(중국어)''라고 말하고 통역을 요청하세요. 당황하지 말고 주소나 주변 건물 이름을 천천히 알려 주세요.',
   ARRAY['긴급전화','안전'], '紧急情况请拨119、112',
   '火灾、急救请拨119，报警（犯罪、事故）请拨112。韩语不方便时，接通后说“Chinese（中文）”，请求翻译服务。请保持冷静，慢慢说出地址或附近建筑的名称。',
   ARRAY['紧急电话','安全'], '2026-12-13T01:05:00Z', '2026-12-13T01:05:00Z')
ON CONFLICT DO NOTHING;
