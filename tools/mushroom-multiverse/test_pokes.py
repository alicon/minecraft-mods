import base64
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import audit
from control import ControlError
import mcp
import pokes
import server


ID = 'f580ed08-b40f-4196-a381-8b12f60f6307'
IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII='
POKE = {'id': ID, 'text': 'It keeps trying to fight while starving.', 'record': 'run-evidence',
        'image': {'mime': 'image/png', 'data': IMAGE}}


class PokeTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.audit = self.home / 'test-audit.sqlite3'
        with audit.connect(self.audit) as db:
            db.executescript(audit.SCHEMA)
            db.execute("""INSERT INTO records VALUES
                          ('run-evidence', 'screenshot', '2026-12-04', 'Mac · Java',
                           'fixture', 'Run view', '', '', '', '{}')""")

    def connect(self):
        return audit.connect(self.audit)

    def test_poke_and_image_are_durable_and_retries_compare_the_payload(self):
        first = pokes.submit(self.home, POKE, 'operator-web', lambda key: key == 'run-evidence')
        second = pokes.submit(self.home, POKE, 'operator-web', lambda _: False)
        self.assertEqual(first, second)
        self.assertEqual(first['status'], 'received')
        self.assertEqual(first['record'], 'run-evidence')
        self.assertEqual(pokes.listing(self.home)['items'], [first])
        self.assertEqual(pokes.asset(self.home, ID), ('image/png', base64.b64decode(IMAGE)))
        with self.assertRaisesRegex(ControlError, 'different poke'):
            pokes.submit(self.home, POKE | {'text': 'A different observation'}, 'operator-web', lambda _: True)
        with pokes.database(self.home) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM poke').fetchone()[0], 1)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM poke_asset').fetchone()[0], 1)

    def test_owner_mcp_reuses_the_receipt_and_advances_one_state_at_a_time(self):
        with patch.object(mcp, 'QA_HOME', self.home), patch.object(mcp, 'connect', self.connect), \
                patch.object(mcp, 'control_enabled', return_value=True):
            received = mcp.run_tool('submit_owner_poke', POKE)
            self.assertEqual(received['status'], 'received')
            link = {'text': 'Filed a structural experiment.', 'url': 'https://github.com/alicon/minecraft-mods/issues/211'}
            with self.assertRaisesRegex(ControlError, 'next poke status'):
                mcp.run_tool('advance_owner_poke', {'id': ID, 'status': 'action', 'evidence': link})
            for status, evidence in [('classified', 'starving'), ('action', link), ('measured', link)]:
                request = {'id': ID, 'status': status, 'evidence': evidence}
                first = mcp.run_tool('advance_owner_poke', request)
                self.assertEqual(first['status'], status)
                self.assertEqual(first, mcp.run_tool('advance_owner_poke', request))
            self.assertEqual(mcp.run_tool('get_owner_pokes', {'id': ID})['kind'], 'starving')
        with patch.object(mcp, 'control_enabled', return_value=False), self.assertRaisesRegex(ValueError, 'disabled'):
            mcp.run_tool('get_owner_pokes', {'id': ID})

    def test_http_uses_existing_owner_access_same_origin_and_control_header(self):
        httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.AuditHTTP)
        httpd.cloudflare = SimpleNamespace(hostname='mushroom.example', allows=lambda _host, token: token == 'owner')
        httpd.access = 'lan'
        thread = Thread(target=httpd.serve_forever)
        thread.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(httpd.shutdown)

        def request(method, route, *, jwt='owner', origin='https://mushroom.example', control='control', body=None):
            conn = HTTPConnection('127.0.0.1', httpd.server_port)
            try:
                conn.request(method, route, json.dumps(body) if body else None, {
                    'Origin': origin, 'X-Multiverse': control, 'Content-Type': 'application/json',
                    'Cf-Access-Jwt-Assertion': jwt,
                })
                response = conn.getresponse()
                return response.status, response.read(), response.getheader('Content-Type')
            finally:
                conn.close()

        with patch.object(server, 'QA_HOME', self.home), patch.object(server, 'connect', self.connect):
            self.assertEqual(request('POST', '/api/control/poke', jwt='guest', body=POKE)[0], 403)
            self.assertEqual(request('POST', '/api/control/poke', origin='https://elsewhere.example', body=POKE)[0], 403)
            self.assertEqual(request('POST', '/api/control/poke', control='review', body=POKE)[0], 400)
            self.assertEqual(request('POST', '/api/control/poke', body=POKE)[0], 202)
            self.assertEqual(request('POST', '/api/control/poke', body=POKE)[0], 202)
            self.assertEqual(request('GET', f'/api/control/poke-image?id={ID}', jwt='guest')[0], 403)
            self.assertEqual(request('GET', f'/api/control/poke-image?id={ID}'),
                             (200, base64.b64decode(IMAGE), 'image/png'))
            status, body, _ = request('GET', '/api/control/pokes')
            self.assertEqual(status, 200)
            self.assertEqual(len(json.loads(body)['items']), 1)
            httpd.cloudflare = None
            self.assertEqual(request('GET', '/lan/api/control/pokes')[0], 403)
