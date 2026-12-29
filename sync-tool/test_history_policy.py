"""Exercise production coverage SQL with historical details."""
import json
from pathlib import Path
import re
import sqlite3
import unittest

SOURCE = (Path(__file__).resolve().parents[1] / 'apps/private/lib/history-policy.ts').read_text(encoding='utf-8')
CUTOFF = '2026-10-28'


class HistoryPolicyTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.executescript('''
        CREATE TABLE events(id TEXT PRIMARY KEY,day TEXT,occurred TEXT,thread TEXT,title TEXT,summary TEXT,project TEXT,model TEXT,input INTEGER,cached INTEGER,output INTEGER,reasoning INTEGER,total INTEGER,cached_known INTEGER DEFAULT 1 NOT NULL,reasoning_known INTEGER DEFAULT 1 NOT NULL);
        CREATE TABLE notes(day TEXT,payload TEXT);
        CREATE TABLE publications(day TEXT,title TEXT);
        CREATE TABLE devices(coverage_start TEXT,coverage_end TEXT);
        CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
        CREATE TABLE thread_projects(thread TEXT,project_id TEXT);
        CREATE TABLE projects(id TEXT);
        CREATE TABLE project_sources(project_id TEXT);
        INSERT INTO devices VALUES('2026-10-27','2026-10-28');
        INSERT INTO notes VALUES('2026-10-27','private'),('2026-10-28','keep');
        INSERT INTO publications VALUES('2026-10-27','private'),('2026-10-28','keep');
        INSERT INTO projects VALUES('old'),('shared');
        INSERT INTO project_sources VALUES('old'),('shared');
        INSERT INTO thread_projects VALUES('a','old'),('b','shared'),('c','shared');
        ''')
        for id, day, occurred, thread, project in [
            ('1', '2026-10-22', '2026-10-22T14:00:00Z', 'a', 'old'),
            ('2', '2026-10-22', '2026-10-22T14:10:00Z', 'a', 'old'),
            ('3', '2026-10-27', '2026-10-27T15:59:59Z', 'b', 'shared'),
            ('4', '2026-10-28', '2026-10-27T16:00:00Z', 'c', 'shared'),
        ]:
            self.db.execute('INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
                            (id,day,occurred,thread,'title','summary',project,'model',100,50,20,10,120))

    def totals(self):
        return self.db.execute('SELECT day,substr(occurred,1,13),sum(input),sum(cached),sum(output),sum(reasoning),sum(total) FROM events GROUP BY 1,2 ORDER BY 1,2').fetchall()

    def coverage(self):
        sql = re.search(r'prepare\(`(INSERT INTO settings.*?)`\)', SOURCE, re.S)[1]
        self.db.execute(sql)
        return json.loads(self.db.execute("SELECT value FROM settings WHERE key='server_coverage'").fetchone()[0])

    def test_full_history_no_cleanup(self):
        self.assertNotIn('DELETE FROM', SOURCE)
        self.assertNotIn('DETAILS_FROM', SOURCE)

    def test_server_coverage_survives_a_shorter_client_history(self):
        expected = {'start':'2026-10-22','end':'2026-10-28'}
        self.assertEqual(self.coverage(), expected)
        self.db.execute("UPDATE devices SET coverage_start='2026-10-28'")
        self.assertEqual(self.coverage(), expected)
        self.db.execute('DELETE FROM events')
        self.assertEqual(self.coverage(), expected)


if __name__ == '__main__':
    unittest.main()
