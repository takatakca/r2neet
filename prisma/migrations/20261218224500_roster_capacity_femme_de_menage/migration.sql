-- Owner decision 2026-12-18 17:20 EST: discretionary booking capacity.
-- Internal roster names only ("Femme de ménage 1/2"); the cleaner count is
-- not a customer choice. 7 days a week, 08:00-17:00 America/Toronto
-- (weekday/startMinute/endMinute are local wall-clock values).
-- Idempotent by displayName; no tariff or service change.

UPDATE "Staff" SET "displayName" = 'Femme de ménage 1'
WHERE "displayName" IN ('Équipe Rapide 1', 'Equipe Rapide 1')
  AND NOT EXISTS (SELECT 1 FROM "Staff" WHERE "displayName" = 'Femme de ménage 1');

UPDATE "Staff" SET "displayName" = 'Femme de ménage 2'
WHERE "displayName" IN ('Équipe Rapide 2', 'Equipe Rapide 2')
  AND NOT EXISTS (SELECT 1 FROM "Staff" WHERE "displayName" = 'Femme de ménage 2');

INSERT INTO "Staff" ("id", "displayName", "active", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, name, true, now(), now()
FROM (VALUES ('Femme de ménage 1'), ('Femme de ménage 2')) AS v(name)
WHERE NOT EXISTS (SELECT 1 FROM "Staff" s WHERE s."displayName" = v.name);

UPDATE "Staff" SET "active" = true, "updatedAt" = now()
WHERE "displayName" IN ('Femme de ménage 1', 'Femme de ménage 2');

-- Empty skills means qualified for every service.
DELETE FROM "StaffSkill"
WHERE "staffId" IN (
  SELECT "id" FROM "Staff"
  WHERE "displayName" IN ('Femme de ménage 1', 'Femme de ménage 2')
);

DELETE FROM "StaffAvailability"
WHERE "staffId" IN (
  SELECT "id" FROM "Staff"
  WHERE "displayName" IN ('Femme de ménage 1', 'Femme de ménage 2')
);

INSERT INTO "StaffAvailability" ("id", "staffId", "weekday", "startMinute", "endMinute")
SELECT gen_random_uuid()::text, s."id", d.weekday, 480, 1020
FROM "Staff" s
CROSS JOIN (VALUES (0), (1), (2), (3), (4), (5), (6)) AS d(weekday)
WHERE s."displayName" IN ('Femme de ménage 1', 'Femme de ménage 2');
