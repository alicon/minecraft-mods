import base64
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest
from uuid import uuid4
from unittest.mock import Mock, patch

import audit
from control import ControlError
import mcp
import pokes
import poke_delivery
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

    def test_a_transient_relay_failure_retries_the_durable_classified_poke(self):
        pokes.submit(self.home, POKE, 'operator-web', lambda _: True)
        send = Mock(side_effect=[TimeoutError(), None])
        with self.assertRaises(TimeoutError):
            poke_delivery.relay_one(self.home, 'existing-implementer', send)
        self.assertEqual(pokes.listing(self.home, ID)['status'], 'classified')
        delivered = poke_delivery.relay_one(self.home, 'existing-implementer', send)
        self.assertEqual(delivered['id'], ID)
        self.assertEqual(delivered['kind'], 'starving')
        self.assertIsNone(poke_delivery.relay_one(self.home, 'existing-implementer', send))
        self.assertEqual(send.call_count, 2)
        self.assertEqual(send.call_args.args[0], 'existing-implementer')
        message = send.call_args.args[1]
        self.assertIn('[User poke via authenticated Mushroom Multiverse]', message)
        self.assertIn('Attached evidence record run-evidence', message)
        self.assertIn(POKE['text'], message)
        self.assertNotIn(IMAGE, message)

    def test_three_same_kind_pokes_create_one_existing_convergence_request(self):
        ids = []
        for _ in range(3):
            key = str(uuid4())
            request = {'id': key, 'text': POKE['text']}
            pokes.submit(self.home, request, 'operator-web', lambda _: True)
            routed = poke_delivery.relay_one(self.home, 'existing-implementer', Mock())
            ids.append(routed['id'])
        at = datetime.now(timezone.utc)
        receipt = poke_delivery.request_review(self.home, at)
        [trigger] = receipt['triggers']
        self.assertEqual(trigger['kind'], 'owner-poke-recurrence')
        self.assertEqual(trigger['poke_kind'], 'starving')
        self.assertEqual(set(trigger['poke_ids']), set(ids))
        self.assertEqual(trigger['count'], 3)
        self.assertIsNone(poke_delivery.request_review(self.home, at))
        knowledge = self.home / 'knowledge'
        (knowledge / 'convergence-request.json').unlink()
        (knowledge / 'convergence-last-review.json').write_text(json.dumps({
            'finished_at': at.isoformat(), 'covered_triggers': [trigger['key']]
        }))
        self.assertIsNone(poke_delivery.request_review(self.home, at + timedelta(minutes=1)))

    def test_recurring_kind_after_a_verified_gated_promotion_triggers_without_three(self):
        revision = 'a' * 40
        pokes.submit(self.home, POKE, 'operator-web', lambda _: True)
        pokes.advance(self.home, {'id': ID, 'status': 'classified', 'evidence': 'starving'})
        evidence = {'text': 'Two benchmark runs cleared', 'url': 'https://mushroommultiverse.com/'}
        pokes.advance(self.home, {'id': ID, 'status': 'action', 'evidence': evidence})
        pokes.advance(self.home, {'id': ID, 'status': 'measured', 'evidence': evidence | {'gated_revision': revision}})
        later = str(uuid4())
        pokes.submit(self.home, {'id': later, 'text': POKE['text']}, 'operator-web', lambda _: True)
        pokes.advance(self.home, {'id': later, 'status': 'classified', 'evidence': 'starving'})
        at = datetime.now(timezone.utc)
        self.assertIsNone(poke_delivery.request_review(self.home, at))
        release = self.home / 'releases/production-mac-java.json'
        release.parent.mkdir()
        release.write_text(json.dumps({'revision': revision, 'at': (at - timedelta(days=1)).isoformat()}))
        gate = self.home / 'bench/gates' / f'{revision}.json'
        gate.parent.mkdir(parents=True)
        gate.write_text(json.dumps({'host': 'mac', 'candidate': revision, 'verdict': 'PASS'}))
        request = poke_delivery.request_review(self.home, at)
        [trigger] = request['triggers']
        self.assertEqual(trigger['kind'], 'owner-poke-after-gated-fix')
        self.assertEqual(trigger['poke_ids'], [later])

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
