import json
import unittest
import sync


def row(kind, **payload):
    return dict(type=kind, payload=payload, timestamp='2026-12-01T12:00:00Z')


def counts(n):
    return dict(input_tokens=n, cached_input_tokens=0, output_tokens=0,
                reasoning_output_tokens=0, total_tokens=n)


def legacy(n, last=None):
    return row('event_msg', type='token_count',
               info=dict(total_token_usage=counts(n), last_token_usage=counts(last) if last else None))


def canonical(n=1130, response='a'):
    return row('token_usage_record', thread_id='t', response_id=response,
               usage=counts(30), thread_token_usage=counts(n))


class DualStreamTests(unittest.TestCase):
    base = [row('session_meta', id='t', cwd='/example'), row('turn_context', turn_id='turn', model='m'), legacy(100,100)]

    def check(self, expected, *tail):
        rows = self.base + list(tail)
        full = sync.parse_records(rows)
        self.assertEqual(sum(e['total'] for e in full), expected)
        cursor, events, dirs = {}, [], set()
        for i,r in enumerate(rows):
            events = sync.parse_records([r], existing=events, cursor=cursor, source_dirs=dirs) if cursor else sync.parse_records(rows[:i+1], cursor=cursor, source_dirs=dirs)
            cursor = json.loads(json.dumps(cursor))
        self.assertEqual(events, full)

    def test_different_origins(self):
        for n in (130,1130):
            for last in (None,30):
                self.check(130,canonical(n),legacy(130,last))
                self.check(130,legacy(130,last),canonical(n))

    def test_reset_and_independent(self):
        self.check(110,legacy(10,10))
        self.check(160,canonical(),canonical(1160,'b'))
        self.check(160,canonical(),legacy(130,30),legacy(160,30))
        self.check(160,canonical(),row('turn_context',turn_id='next',model='m'),legacy(130,30))
        self.check(160,canonical(),legacy(130,30),canonical(1160,'b'),legacy(160,30))

    def test_replay(self):
        self.check(130,canonical(),legacy(130,30),canonical(1160),legacy(130,30))
        self.check(130,canonical(),legacy(130,30),legacy(130,30))

    def test_ambiguous(self):
        other=legacy(130,30)
        other['payload']['info']['last_token_usage']['cached_input_tokens']=5
        self.check(160,canonical(),other)
        late=legacy(130,30)
        late['timestamp']='2026-12-01T12:00:10Z'
        self.check(160,canonical(),late)

    def test_history_plan(self):
        audit = []
        sync.parse_records(self.base+[canonical(),legacy(130,30)],audit=audit)
        self.assertEqual(len(audit),1)
        self.assertEqual(audit[0]['total'],30)
        self.assertNotEqual(audit[0]['drop'],audit[0]['keep'])
        self.assertEqual(audit[0]['at'],'2026-12-01T12:00:00.000Z')
        self.assertNotIn('thread',audit[0])
