-- Retain numerical usage and fee totals while removing the retired model dimension.
UPDATE public_calendar
SET payload = json_set(payload, '$.days', json((
 SELECT json_group_array(json(json_remove(value, '$.usage.models')))
 FROM json_each(public_calendar.payload, '$.days')
)))
WHERE json_valid(payload) AND EXISTS (
 SELECT 1 FROM json_each(public_calendar.payload, '$.days')
 WHERE json_type(value, '$.usage.models') IS NOT NULL
);
