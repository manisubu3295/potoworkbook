-- PO and WO numbers carry the site code: {ENTITY}{DISTRICT}/{SEQ}/{FY} becomes {ENTITY}{SITE}/{SEQ}/{FY}
-- (client's request, 2026-12-21). A site with no code still prints the district code. Estimate and
-- quotation patterns are not changed.
UPDATE "Entity" SET "poPattern" = replace("poPattern", '{DISTRICT}', '{SITE}') WHERE "poPattern" LIKE '%{DISTRICT}%';
UPDATE "Entity" SET "woPattern" = replace("woPattern", '{DISTRICT}', '{SITE}') WHERE "woPattern" LIKE '%{DISTRICT}%';
