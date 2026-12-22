from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import Mock, patch

import approvals
import mcp
import server
from control import ControlError, enqueue, process_commands, status


def command(target, action, name='request-1'):
    return {'request_id': name, 'target': target, 'action': action}


class ControlTest(unittest.TestCase):
    def test_runner_status_separates_problem_from_operator_action(self):
        from control import describe_lane
        blocked = describe_lane('mac-bedrock', {'state': 'blocked',
                                 'reason': 'Enable Accessibility and Screen & System Audio Recording for Mushroom Mac QA.'})
        self.assertEqual(blocked['tone'], 'attention')
        self.assertIn('Accessibility', blocked['problem'])
        self.assertIn('System Settings', blocked['next_action'])
        retry = describe_lane('switch', {'state': 'cooldown', 'last_problem': 'The console did not show Minecraft Worlds.'})
        self.assertEqual(retry['tone'], 'waiting')
        self.assertIn('did not show', retry['problem'])
        self.assertIn('automatically', retry['next_action'])

    def test_retail_setup_describes_the_current_blocker_and_automatic_retry(self):
        from control import describe_lane
        for grant in ('Accessibility', 'Screen & System Audio Recording',
                      'Accessibility and Screen & System Audio Recording'):
            reason = f'Enable {grant} for the Mushroom Mac QA helper.'
            row = describe_lane('mac-bedrock', {'state': 'blocked', 'reason': reason})
            self.assertIn('Privacy & Security', row['next_action'])
            self.assertIn(reason, row['next_action'])
            self.assertNotIn('both permissions', row['next_action'])
        locked = describe_lane('mac-bedrock', {'state': 'blocked', 'reason': 'The Mac desktop is locked.',
                                               'waiting_for': 'Mac desktop unlock'})
        self.assertIn('Unlock', locked['next_action'])
        self.assertIn('automatically', locked['next_action'])

    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.home = Path(root.name)

    def test_runner_status_reports_fresh_review_backpressure(self):
        state = self.home / 'bench'
        state.mkdir()
        row = {'pending': 34, 'held': True, 'pause_at': 24, 'resume_at': 12}
        (state / 'review-backpressure-linux.json').write_text(json.dumps(dict(row, observed_at=480)))
        (state / 'review-backpressure-mac.json').write_text(json.dumps(dict(row, observed_at=100)))
        with patch('control.time.time', return_value=500):
            self.assertEqual(status(self.home)['review_backpressure'], {'linux': row})

    def test_enqueue_is_idempotent_and_rejects_arbitrary_targets(self):
        request = command('java', 'restart')
        self.assertEqual(enqueue(self.home, request, 'test', 100), enqueue(self.home, request, 'test', 101))
        with self.assertRaisesRegex(ControlError, 'already belongs'):
            enqueue(self.home, command('java', 'pause'), 'test')
        with self.assertRaisesRegex(ControlError, 'pending'):
            enqueue(self.home, command('java', 'pause', 'another'), 'test')
        with self.assertRaisesRegex(ControlError, 'unavailable'):
            enqueue(self.home, command('arbitrary.service', 'restart', 'other'), 'test')

    def test_switch_restarts_only_after_the_owned_runner_drains(self):
        enqueue(self.home, command('switch', 'restart'), 'test', 100)
        start = Mock(return_value=True)
        process_commands(self.home, 110, inspect_job=lambda _: True, start_job=start)
        marker = self.home / 'switch-supervisor/paused'
        self.assertEqual(marker.read_text(), 'control-restart:request-1')
        self.assertEqual(status(self.home)['commands'][0]['state'], 'draining')
        start.assert_not_called()
        process_commands(self.home, 120, inspect_job=lambda _: False, start_job=start)
        self.assertFalse(marker.exists())
        self.assertEqual(status(self.home)['commands'][0]['state'], 'applied')
        start.assert_called_once_with('com.alicon.mushroom-switch-supervisor')
        process_commands(self.home, 125, inspect_job=lambda _: False, start_job=start)
        start.assert_called_once()

    def test_java_pause_and_resume_change_only_the_dispatch_marker(self):
        start = Mock()
        marker = self.home / 'dads-beast/paused'
        for action, expected in (('pause', True), ('resume', False)):
            enqueue(self.home, command('java', action, action), 'test', 100)
            process_commands(self.home, 110, inspect_job=Mock(), start_job=start)
            self.assertEqual(marker.exists(), expected)
        start.assert_not_called()

    def test_configured_runner_joins_the_api_with_its_own_pause_path(self):
        config = self.home / 'meta-supervisor/config.json'
        config.parent.mkdir()
        config.write_text(json.dumps({'adapters': {'Mod QA': {'control_id': 'mod-qa', 'job': 'example.mod-qa',
                                                              'pause_file': 'mod-qa/paused'}}}))
        result = enqueue(self.home, command('mod-qa', 'pause'), 'test', 100)
        self.assertEqual(result['state'], 'queued')
        process_commands(self.home, 110, inspect_job=Mock(), start_job=Mock())
        self.assertTrue((self.home / 'mod-qa/paused').is_file())
        self.assertIn('mod-qa', {runner['id'] for runner in status(self.home)['runners']})

    def test_mcp_status_is_read_only_without_operator_opt_in(self):
        with patch.dict(mcp.os.environ, {'MUSHROOM_MULTIVERSE_CONTROL': '0'}), patch.object(mcp, 'QA_HOME', self.home):
            tools = mcp.handle('tools/list', {})['tools']
            self.assertIn('get_harness_status', {tool['name'] for tool in tools})
            self.assertNotIn('request_harness_action', {tool['name'] for tool in tools})
            with self.assertRaisesRegex(ValueError, 'disabled'):
                mcp.run_tool('request_harness_action', command('java', 'restart'))
        with patch.dict(mcp.os.environ, {'MUSHROOM_MULTIVERSE_CONTROL': '1'}), patch.object(mcp, 'QA_HOME', self.home):
            self.assertEqual(mcp.run_tool('request_harness_action', command('coordinator', 'check'))['state'], 'queued')
            self.assertEqual(mcp.run_tool('get_harness_status', {})['commands'][0]['source'], 'operator-mcp')

    def test_http_requires_owner_auth_and_same_origin_for_control(self):
        class Access:
            hostname = 'mushroom.example'
            email = 'owner@mushroom.example'

            def allows(self, host, token):
                return host == self.hostname and token == 'test-owner'

        httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.AuditHTTP)
        httpd.cloudflare = Access()
        httpd.access = 'local-test'
        worker = Thread(target=httpd.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        headers = {'Host': Access.hostname, 'Origin': 'https://' + Access.hostname,
                   'Content-Type': 'application/json', 'X-Multiverse': 'control'}

        def request(method, path, auth=None, *, payload=None, **override):
            with patch.object(server, 'QA_HOME', self.home):
                connection = HTTPConnection('127.0.0.1', httpd.server_port, timeout=5)
                try:
                    arguments = dict(headers, **override)
                    if auth:
                        arguments['Cf-Access-Jwt-Assertion'] = auth
                    body = None
                    if method == 'POST':
                        body = json.dumps(command('coordinator', 'check') if payload is None else payload)
                    connection.request(method, path, body, arguments)
                    response = connection.getresponse()
                    return response.status, json.loads(response.read())
                finally:
                    connection.close()

        endpoint = '/api/control/actions'
        self.assertEqual(request('POST', endpoint)[0], 403)
        self.assertEqual(request('POST', endpoint, 'test-owner', Origin='https://other.example')[0], 403)
        self.assertEqual(request('POST', endpoint, 'test-owner', **{'X-Multiverse': 'review'})[0], 400)
        self.assertEqual(request('POST', endpoint, 'test-owner')[0], 202)
        self.assertEqual(request('GET', '/api/control', 'test-owner')[1]['commands'][0]['state'], 'queued')

        audit = self.home / 'decisions.sqlite3'
        connect = server.connect
        pending = dict(id='owner-boundary-test', agent='QA candidate', action='Raise attempt limit',
                       scope='one disposable job', boundary='attempt limit', reason='Test the owner gate')
        with connect(audit) as db:
            approvals.submit(db, pending)
        approval = '/api/control/approval'
        approve = dict(id=pending['id'], state='approved')
        deny = dict(id=pending['id'], state='denied')
        with patch.object(server, 'connect', side_effect=lambda: connect(audit)):
            self.assertEqual(request('POST', approval, 'test-candidate', payload=approve)[0], 403)
            self.assertEqual(request('POST', approval, 'test-owner', payload=approve,
                                     Origin='https://other.example')[0], 403)
            self.assertEqual(request('GET', '/api/approvals', 'test-owner')[1]['items'][0]['state'], 'pending')
            code, decision = request('POST', approval, 'test-owner', payload=deny)
            self.assertEqual((code, decision['state'], decision['decided_by']), (200, 'denied', Access.email))
            self.assertEqual(request('POST', approval, 'test-owner', payload=approve)[0], 409)
        httpd.cloudflare = None
        self.assertEqual(request('GET', '/local-test/api/control')[1]['can_manage'], False)
        self.assertEqual(request('POST', '/local-test' + endpoint)[0], 403)

    def test_readonly_cloudflare_viewer_can_read_but_cannot_mutate_or_read_owner_endpoints(self):
        from base64 import urlsafe_b64encode
        import time as time_module
        import access_origin

        audience = 'a' * 64
        gate = access_origin.Access(
            'mushroom.example', 'test-team', audience, 'owner@mushroom.example',
            readonly_emails=('Viewer@Example.com', 'owner@mushroom.example'),
        )
        self.assertEqual(gate.readonly_emails, frozenset({'viewer@example.com'}))

        def make_jwt(email):
            encode = lambda obj: urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip('=')
            header = encode({'alg': 'RS256', 'kid': 'k1'})
            payload = encode({
                'iss': 'https://test-team.cloudflareaccess.com',
                'aud': [audience],
                'email': email,
                'type': 'app',
                'exp': time_module.time() + 300,
                'nbf': time_module.time() - 60,
            })
            return f'{header}.{payload}.c2ln'

        with patch.object(access_origin, 'certificate_for', return_value='CERT'), \
                patch.object(access_origin, 'verify_signature', return_value=True):
            self.assertEqual(gate.authenticate('mushroom.example', make_jwt('owner@mushroom.example')), 'owner')
            self.assertEqual(gate.authenticate('mushroom.example', make_jwt('viewer@example.com')), 'viewer')
            self.assertIsNone(gate.authenticate('mushroom.example', make_jwt('stranger@example.com')))
            self.assertTrue(gate.allows('mushroom.example', make_jwt('viewer@example.com')))

        class RoleAccess:
            hostname = 'mushroom.example'
            email = 'owner@mushroom.example'

            def authenticate(self, host, token):
                if host != self.hostname:
                    return None
                return {'test-owner': 'owner', 'test-viewer': 'viewer'}.get(token)

            def allows(self, host, token):
                return self.authenticate(host, token) is not None

        httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.AuditHTTP)
        httpd.cloudflare = RoleAccess()
        httpd.access = 'local-test'
        worker = Thread(target=httpd.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)

        import audit as audit_mod
        audit = self.home / 'readonly-test.sqlite3'
        connect = server.connect
        with connect(audit) as db:
            db.executescript(audit_mod.SCHEMA)
            approvals.submit(db, dict(id='owner-only-req', agent='QA', action='Raise cap',
                                      scope='job', boundary='cap', reason='test'))

        def call(method, path, token, payload=None, extra_headers=None):
            with patch.object(server, 'QA_HOME', self.home), \
                    patch.object(server, 'connect', side_effect=lambda: connect(audit)):
                conn = HTTPConnection('127.0.0.1', httpd.server_port, timeout=5)
                try:
                    hdrs = {'Host': RoleAccess.hostname, 'Origin': 'https://' + RoleAccess.hostname,
                            'Cf-Access-Jwt-Assertion': token}
                    if extra_headers:
                        hdrs.update(extra_headers)
                    body = None
                    if method == 'POST':
                        hdrs.setdefault('Content-Type', 'application/json')
                        body = json.dumps(payload or {})
                    conn.request(method, path, body, hdrs)
                    resp = conn.getresponse()
                    return resp.status, json.loads(resp.read())
                finally:
                    conn.close()

        # Viewer can read dashboard/control/overview/jobs with can_manage=False and read_only=True
        code, ctrl = call('GET', '/api/control', 'test-viewer')
        self.assertEqual((code, ctrl['can_manage'], ctrl['read_only']), (200, False, True))
        code, ov = call('GET', '/api/overview', 'test-viewer')
        self.assertEqual((code, ov['can_manage'], ov['read_only']), (200, False, True))
        code, jobs = call('GET', '/api/qa/jobs', 'test-viewer')
        self.assertEqual((code, jobs['can_manage'], jobs['read_only']), (200, False, True))

        # Viewer is blocked from owner-only GET endpoints
        for owner_get in ('/api/approvals', '/api/control/pokes', '/api/control/poke-image?id=x'):
            self.assertEqual(call('GET', owner_get, 'test-viewer')[0], 403, owner_get)

        # Viewer is blocked from ALL POST mutations
        for path, hdrs, body in (
            ('/api/control/actions', {'X-Multiverse': 'control'}, command('coordinator', 'check')),
            ('/api/control/approval', {'X-Multiverse': 'control'}, {'id': 'owner-only-req', 'state': 'approved'}),
            ('/api/control/poke', {'X-Multiverse': 'control'}, {'note': 'hi'}),
            ('/api/control/jobs', {'X-Multiverse': 'control'}, {'objective': 'test'}),
            ('/api/feedback', {'X-Multiverse': 'review'}, {'key': 'r1', 'kind': 'question', 'body': 'hi'}),
            ('/api/feedback/resolve', {'X-Multiverse': 'review'}, {'id': 1, 'state': 'resolved'}),
            ('/api/qa/bugs', {'X-Multiverse': 'qa'}, {'title': 'bug'}),
            ('/api/qa/fixes', {'X-Multiverse': 'qa'}, {'bug_id': '1'}),
            ('/api/qa/assignments', {'X-Multiverse': 'qa'}, {'platform': 'Mac · Java'}),
        ):
            self.assertEqual(call('POST', path, 'test-viewer', body, hdrs)[0], 403, path)

        # Owner still has full read/write permissions
        code, owner_ctrl = call('GET', '/api/control', 'test-owner')
        self.assertEqual((code, owner_ctrl['can_manage'], owner_ctrl['read_only']), (200, True, False))
        self.assertEqual(call('GET', '/api/approvals', 'test-owner')[0], 200)
        self.assertEqual(call('POST', '/api/control/actions', 'test-owner',
                              command('coordinator', 'check'), {'X-Multiverse': 'control'})[0], 202)


if __name__ == '__main__':
    unittest.main()
