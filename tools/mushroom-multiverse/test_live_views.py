import base64
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch

from live_views import LiveCapture, LiveViewIndex, fleet_hosts, list_views
import server


FRAME = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAowAAAAASUVORK5CYII="
)


class LiveViewsTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.qa = self.root / "qa"
        self.temp = self.root / "tmp"

    def test_fleet_hosts_project_linux_usage_and_intentional_windows_offline(self):
        pool = self.qa / 'dads-beast'
        pool.mkdir(parents=True)
        (pool / 'pool-state.json').write_text(json.dumps({
            'at_utc': '2026-12-05T00:00:00+00:00',
            'bench_slots': {'linux': 4, 'windows': 0},
            'linux': {'status': 'online', 'bench_active_count': 2, 'starting_count': 1,
                      'available_bytes': 26 * 1024**3, 'transport': 'operator-local'},
            'windows': {'status': 'offline', 'reason': 'booted on demand'},
        }))
        linux, windows = fleet_hosts(self.qa, now=1796428800)
        self.assertEqual(linux, {'platform': 'linux', 'label': "Dad's Beast · Linux Java", 'status': 'online',
                                 'slots': 4, 'active': 2, 'starting': 1, 'available_gib': 26.0})
        self.assertEqual(windows['status'], 'offline')
        self.assertEqual(windows['reason'], 'booted on demand')

    def test_expired_pool_sample_does_not_mask_the_configured_host_states(self):
        pool = self.qa / 'dads-beast'
        pool.mkdir(parents=True)
        (pool / 'pool-config.json').write_text(json.dumps({
            'dads_beast_os': 'linux', 'bench_slots': {'linux': 11},
        }))
        (pool / 'pool-state.json').write_text(json.dumps({
            'at_utc': '2026-12-05T00:00:00+00:00',
            'linux': {'status': 'online', 'bench_active_count': 2, 'available_bytes': 26 * 1024**3},
        }))
        linux, windows = fleet_hosts(self.qa, now=1796429100)
        self.assertEqual((linux['status'], linux['slots'], linux['active'], linux['available_gib']),
                         ('stale', 11, None, None))
        self.assertEqual((windows['status'], windows['reason']), ('offline', 'booted on demand'))

    def test_discovery_is_reused_within_the_frame_refresh_window(self):
        index = LiveViewIndex()
        with patch('live_views.time.monotonic', side_effect=[10, 12, 14, 15]), \
                patch('live_views.list_views', side_effect=[['first'], ['refreshed']]) as discover:
            self.assertEqual(index.get(self.qa, discover), ('first',))
            self.assertEqual(index.get(self.qa, discover), ('first',))
            self.assertEqual(index.get(self.qa, discover), ('refreshed',))

    def report(self, name, stage="expedition", status="ready", age=0):
        if stage == "assisted":
            folder = self.temp / "mushroom-fortress-watch.abcdef" / "build/playtest-reports"
            marker = "assisted-runner-heartbeat"
        else:
            folder = self.qa / "mac-java-reports"
            marker = "actions.jsonl"
        report = folder / ("expedition-survival." + name)
        report.mkdir(parents=True)
        (report / "status").write_text(status)
        (report / "campaign-launch").write_text("stage=" + stage + "\n")
        activity = report / marker
        activity.touch()
        at = time.time() - age
        os.utime(activity, (at, at))
        return report

    def test_only_fresh_ready_java_runs_are_offered(self):
        fresh = self.report("abcdef")
        assisted = self.report("ghijkl", stage="assisted")
        self.report("mnopqr", age=200)
        self.report("stuvwx", status="finished")
        self.report("zzzsss", stage="assisted", age=40)
        (fresh.parent / "expedition-survival.symlink").symlink_to(fresh)
        visible = list_views(self.qa, self.temp)
        self.assertEqual([view.report for view in visible], [assisted, fresh])
        self.assertFalse((fresh / "campaign-progress-view").exists())

    def test_capture_requires_complete_png_and_removes_its_queue_entry(self):
        report = self.report("abcdef")
        views = list_views(self.qa, self.temp)
        marker = report / "campaign-progress-view"
        frames = report / "progress-screenshots"
        frames.mkdir()

        def native_capture():
            deadline = time.monotonic() + 1
            while not marker.exists() and time.monotonic() < deadline:
                time.sleep(0.01)
            label = marker.read_text().strip()
            marker.unlink()
            (frames / (label + ".png")).write_bytes(FRAME)

        with ThreadPoolExecutor(max_workers=1) as executor:
            proof = executor.submit(native_capture)
            self.assertEqual(LiveCapture().frame(views[0]), FRAME)
            proof.result()
        self.assertFalse(marker.exists())
        self.assertEqual(list(frames.iterdir()), [])
        self.assertIsNone(LiveCapture(timeout=0.03).frame(views[0]))
        self.assertFalse(marker.exists())

    def test_windows_benchmark_publishes_only_fresh_report_lines(self):
        root = self.qa / "bench/runs" / ("a" * 40) / "S1-stone/seed-1/attempt"
        root.mkdir(parents=True)
        projection = root / "windows-debug-view.json"
        run = "expedition-survival.win-20261203-190000-aabbccdd"
        lines = ["Objective · Find a bed", "Acted on · craft"]
        projection.write_text(json.dumps({"run": run, "lines": lines}), encoding="utf-8")
        self.assertEqual(list_views(self.qa, self.temp)[0].summary(), {
            "id": run, "platform": "Windows · Java", "title": "Survival benchmark",
            "frame_available": False, "debug_lines": lines,
        })
        stale = time.time() - 26
        os.utime(projection, (stale, stale))
        self.assertEqual(list_views(self.qa, self.temp), [])

    def test_linux_watched_trial_publishes_its_own_lines_and_accepts_a_frame_request(self):
        run = 'linux-' + 'a' * 24
        root = self.qa / 'bench/linux-live' / run
        root.mkdir(parents=True)
        lines = ['Objective · Find iron', 'Mushroom last seen · 14 HP']
        (root / 'linux-debug-view.json').write_text(json.dumps({'run': run, 'lines': lines, 'frame_available': True}))
        view, = list_views(self.qa, self.temp)
        self.assertEqual(view.summary(), {'id': run, 'platform': 'Linux · Java', 'title': 'Survival benchmark',
                                         'frame_available': True, 'debug_lines': lines})
        capture = LiveCapture()
        self.assertIsNone(capture.frame(view))
        self.assertRegex((root / 'linux-live-view-request').read_text(), r'^99-live-multiverse-[a-f0-9]{16}$')
        (root / 'linux-live-frame.png').write_bytes(FRAME)
        self.assertEqual(capture.frame(view), FRAME)

    def test_dojo_thinking_prioritizes_the_same_narration_sent_to_chat(self):
        run = 'linux-' + 'a' * 24
        root = self.qa / 'bench/linux-live' / run
        root.mkdir(parents=True)
        lines = ['Dojo · gap · Jump the Gap · white belt', 'Try 3', 'Decision · Trying: sprint',
                 'NEW RECORD · plains', 'Avatar · I did it. I’m going to pretend that was easy.']
        (root / 'linux-debug-view.json').write_text(json.dumps({'run': run, 'lines': lines}))
        view, = list_views(self.qa, self.temp)
        summary = view.summary()
        self.assertEqual(summary['thinking'], 'NEW RECORD · ' + lines[-1])
        self.assertEqual(summary['debug_lines'], lines)

    def test_mac_frozen_benchmark_shows_lines_when_it_cannot_capture(self):
        report = self.qa / "bench/runs" / ("a" * 40) / "S2-iron/seed-1/attempt/expedition-survival.abcdef"
        report.mkdir(parents=True)
        (report / "status").write_text("ready")
        (report / "campaign-launch").write_text("stage=iron\n")
        (report / "actions.jsonl").touch()
        lines = ["Objective · Find iron"]
        (report / "debug-view.json").write_text(json.dumps(lines))
        view, = list_views(self.qa, self.temp)
        self.assertEqual(view.debug_lines(), lines)
        self.assertFalse(view.frame_available)
        self.assertIsNone(LiveCapture().frame(view))
        self.assertFalse((report / "campaign-progress-view").exists())
        (report / "restored-checkpoint.json").write_text("{}")
        view, = list_views(self.qa, self.temp)
        self.assertTrue(view.frame_available)

    def test_windows_screenshot_is_requested_on_demand_and_expires(self):
        root = self.qa / "bench/runs" / ("a" * 40) / "S1-stone/seed-1/attempt"
        root.mkdir(parents=True)
        projection = root / "windows-debug-view.json"
        projection.write_text(json.dumps({"run": "expedition-survival.win-20261203-190000-aabbccdd",
                                          "lines": ["Objective · Find a bed"], "frame_available": True}))
        view = list_views(self.qa, self.temp)[0]
        request = root / "windows-live-view-request"
        self.assertFalse(request.exists())
        self.assertTrue(view.summary()["frame_available"])
        self.assertEqual(view.summary()["platform"], "Windows · Java")
        capture = LiveCapture()
        self.assertIsNone(capture.frame(view))
        label = request.read_text()
        self.assertRegex(label, r"^99-live-multiverse-[a-f0-9]{16}$")
        png = root / "windows-live-frame.png"
        png.write_bytes(FRAME)
        self.assertEqual(capture.frame(view), FRAME)
        self.assertEqual(request.read_text(), label)
        stale = time.time() - 26
        os.utime(png, (stale, stale))
        os.utime(request, (stale, stale))
        self.assertIsNone(capture.frame(view))
        self.assertNotEqual(request.read_text(), label)

    def test_frame_and_listing_require_existing_site_authorization(self):
        report = self.report("abcdef")
        lines = ["Objective · Return to camp", "Mushroom last seen · 12 HP"]
        (report / "debug-view.json").write_text(json.dumps(lines), encoding="utf-8")
        windows = self.qa / "bench/runs" / ("a" * 40) / "S1-stone/seed-1/attempt"
        windows.mkdir(parents=True)
        windows_run = "expedition-survival.win-20261203-190000-aabbccdd"
        (windows / "windows-debug-view.json").write_text(json.dumps({"run": windows_run, "lines": lines,
                                                                    "frame_available": True}))
        views = list_views(self.qa, self.temp)

        class Access:
            def allows(self, host, token):
                return host == "mushroom.test" and token == "test-owner"

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.AuditHTTP)
        httpd.cloudflare = Access()
        httpd.access = "local-test"
        Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)

        def request(path, authenticated=False):
            connection = HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
            try:
                headers = {"Host": "mushroom.test"}
                if authenticated:
                    headers["Cf-Access-Jwt-Assertion"] = "test-owner"
                connection.request("GET", path, headers=headers)
                reply = connection.getresponse()
                return reply.status, reply.getheader("Content-Type"), reply.read()
            finally:
                connection.close()

        with patch.object(server, "list_views", return_value=views), patch.object(server.LIVE_CAPTURE, "frame", return_value=FRAME) as capture:
            route = "/api/live-views/" + report.name + "/frame"
            windows_route = "/api/live-views/" + windows_run + "/frame"
            self.assertEqual(request(route)[0], 403)
            self.assertEqual(request(windows_route)[0], 403)
            self.assertEqual(request("/api/live-views")[0], 403)
            capture.assert_not_called()
            listing = request("/api/live-views", authenticated=True)
            published = next(view for view in json.loads(listing[2])["views"] if view["id"] == report.name)
            self.assertEqual(published["id"], report.name)
            self.assertEqual(published["debug_lines"], lines)
            capture.assert_not_called()
            self.assertEqual(request(route, authenticated=True), (200, "image/png", FRAME))
            self.assertEqual(request(windows_route, authenticated=True), (200, "image/png", FRAME))
            self.assertEqual(request("/api/live-views/../frame", authenticated=True)[0], 404)
