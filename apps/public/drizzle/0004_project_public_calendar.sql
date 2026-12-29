-- Rebuild legacy snapshots from the public field allowlist.
WITH projected AS (
 SELECT id,
   (SELECT json_group_object(k.key, json(k.value_json)) FROM (
     SELECT root.key,
       CASE root.key
         WHEN 'days' THEN (SELECT json_group_array(json((
           SELECT json_group_object(field.key, json(CASE field.key
             WHEN 'usage' THEN (SELECT json_group_object(part.key, json(day.value -> part.fullkey)) FROM json_each(day.value, '$.usage') part
                                WHERE part.key IN ('input','output','cached','reasoning') AND part.type IN ('integer','null'))
             WHEN 'billing' THEN (SELECT json_group_object(part.key, json(day.value -> part.fullkey)) FROM json_each(day.value, '$.billing') part
                                  WHERE (part.key IN ('usdPico','cnyPico') AND part.type='text' AND part.value NOT GLOB '*[^0-9]*')
                                     OR (part.key IN ('pricedTokens','unpricedTokens','cnyTokens') AND part.type='integer'))
             ELSE day.value -> field.fullkey END))
           FROM json_each(day.value) field
           WHERE (field.key='day' AND field.type='text' AND field.value GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
              OR (field.key IN ('tokens','tasks','projects') AND field.type='integer')
              OR (field.key IN ('tasksIncomplete','projectsIncomplete') AND field.type IN ('true','false'))
              OR (field.key='hours' AND field.type='array' AND NOT EXISTS (SELECT 1 FROM json_each(field.value) WHERE type<>'integer'))
              OR (field.key IN ('usage','billing') AND field.type='object')
         ))) FROM json_each(root.value) day WHERE day.type='object')
         WHEN 'coverage' THEN (SELECT json_group_array(json((
           SELECT json_group_object(field.key,field.value) FROM json_each(span.value) field
           WHERE field.key IN ('start','end') AND field.type='text' AND field.value GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
         ))) FROM json_each(root.value) span WHERE span.type='object')
         WHEN 'periods' THEN (SELECT json_group_array(json((
           SELECT json_group_object(field.key,json(period.value -> field.fullkey)) FROM json_each(period.value) field
           WHERE (field.key='key' AND field.type='text' AND (
             field.value GLOB 'year:[0-9][0-9][0-9][0-9]' OR field.value GLOB 'month:[0-9][0-9][0-9][0-9]-[0-9][0-9]'
             OR field.value GLOB 'week:[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
             OR field.value GLOB 'recent:[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'))
             OR (field.key IN ('tasks','projects') AND field.type='integer')
         ))) FROM json_each(root.value) period WHERE period.type='object')
         WHEN 'totals' THEN (SELECT json_group_object(field.key,json(root.value -> field.fullkey)) FROM json_each(root.value) field
           WHERE (field.key IN ('tasks','projects') AND field.type='integer')
              OR (field.key IN ('tasksIncomplete','projectsIncomplete') AND field.type IN ('true','false')))
       END value_json
     FROM json_each(public_calendar.payload) root
     WHERE (root.key IN ('days','coverage','periods') AND root.type='array') OR (root.key='totals' AND root.type='object')
   ) k) payload
 FROM public_calendar WHERE json_valid(payload)
)
UPDATE public_calendar
SET payload = projected.payload
FROM projected
WHERE public_calendar.id=projected.id AND public_calendar.payload<>projected.payload;
