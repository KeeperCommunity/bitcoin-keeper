"""Run the checked-in Python step with synthetic GitHub data and no network."""
import errno
import io
import json
import socket
import ssl
import unittest
from contextlib import redirect_stderr, redirect_stdout
from http.client import BadStatusLine, RemoteDisconnected
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import mock_open, patch

import yaml


WORKFLOW = Path(__file__).resolve().parents[1] / "workflows/rag-ingest-release.yml"
FLOW = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
JOB = FLOW["jobs"]["ingest"]
STEP, = JOB["steps"]
KEY = "fixture-only-key"
TAG = "v0.0.1"
TITLE = 'Fixture "title" `echo nope`'
BODY = '## Changes\r\n\n- "quotes" and `ticks` \\ ☃\n$(exit 1) ${{ secrets.FAKE }}\n::error::fixture\n\n'


class ReleaseIngestion(unittest.TestCase):
    def test_public_release_only(self):
        self.assertEqual(FLOW["on"], {"release": {"types": ["published"]}})
        self.assertEqual(FLOW["permissions"], {})
        self.assertEqual(FLOW["concurrency"], {
            "group": "rag-ingest-release-${{ github.event.release.id }}",
            "cancel-in-progress": False,
        })
        self.assertEqual(list(FLOW["jobs"]), ["ingest"])
        self.assertEqual(JOB["if"].split(" && "), [
            "github.repository == 'KeeperCommunity/bitcoin-keeper'",
            "github.repository_id == '470904030'",
            "toJSON(github.event.repository.private) == 'false'",
            "toJSON(github.event.release.draft) == 'false'",
            "toJSON(github.event.release.prerelease) == 'false'",
        ])
        self.assertEqual(STEP["shell"], "python")
        self.assertEqual(STEP["env"], {"RAG_ADMIN_KEY": "${{ secrets.RAG_ADMIN_KEY }}"})
        self.assertNotIn("${{", STEP["run"])

    def run_step(self, response=None, *, send_error=None, body=BODY, title=TITLE,
                 tag=TAG, key=KEY, attempt="1"):
        event = {"action": "published", "release": {
            "tag_name": tag, "name": title, "body": body, "draft": False, "prerelease": False,
        }}
        recorded = []
        success = isinstance(response, int) and 200 <= response < 300
        env = {"GITHUB_EVENT_PATH": "event.json", "GITHUB_RUN_ATTEMPT": attempt}
        if key is not None:
            env["RAG_ADMIN_KEY"] = key
        logs = io.StringIO()
        with (
            patch("os.environ", env),
            patch("builtins.open", mock_open(read_data=json.dumps(event))),
            patch("socket.getaddrinfo", side_effect=AssertionError("DNS forbidden")),
            patch("socket.socket", side_effect=AssertionError("network forbidden")),
            patch("http.client.HTTPSConnection") as connect,
            patch("time.sleep") as sleep,
            redirect_stdout(logs), redirect_stderr(logs),
        ):
            client = connect.return_value
            # Record the server-side write before the response can be lost.
            # A second POST would get a 200 and incorrectly mask the failure.
            client.request.side_effect = send_error or (lambda *args: recorded.append(args))
            client.getresponse.side_effect = [
                SimpleNamespace(status=response) if isinstance(response, int) else response,
                SimpleNamespace(status=200),
            ]
            try:
                exec(compile(STEP["run"], str(WORKFLOW), "exec"), {})
            except SystemExit as exc:
                self.assertFalse(success, exc.code)
                self.assertTrue(exc.code)
                print(exc.code, file=logs)
            else:
                self.assertTrue(success, "expected the step to fail")

        for text in (KEY, TITLE, "::error::fixture", "sensitive detail"):
            self.assertNotIn(text, logs.getvalue())
        sleep.assert_not_called()
        if response is None and send_error is None:
            connect.assert_not_called()
            return
        connect.assert_called_once_with("relay.bitcoinkeeper.app", timeout=20)
        client.close.assert_called_once_with()
        client.request.assert_called_once()
        if not success:
            self.assertIn("audit", logs.getvalue().lower())
            self.assertIn("explicit", logs.getvalue().lower())
        if send_error is not None:
            client.getresponse.assert_not_called()
            self.assertEqual(recorded, [])
            return
        client.getresponse.assert_called_once_with()
        self.assertEqual(len(recorded), 1)
        method, path, data, headers = recorded[0]
        self.assertEqual((method, path), ("POST", "/addRagChunk"))
        self.assertEqual(headers, {"admin-key": KEY, "Content-Type": "application/json"})
        self.assertEqual(json.loads(data), {
            "content": f"Bitcoin Keeper {tag}\n\n{body or ''}",
            "title": title or "",
            "metadata": {"type": "release_notes", "version": tag},
        })

    def test_exact_copy_and_single_submission(self):
        self.run_step(200)
        self.run_step(201, tag="v0.0.2", body=BODY * 2000)
        self.run_step(204, body="")
        self.run_step(299, body=None, title=None)

    def test_post_recorded_then_response_lost_never_resubmits(self):
        for error in (TimeoutError, RemoteDisconnected, ConnectionResetError, BadStatusLine):
            with self.subTest(error=error):
                self.run_step(error("sensitive detail"))

    def test_send_failure_never_resubmits(self):
        for error in (socket.gaierror(), TimeoutError(), ConnectionRefusedError(),
                      OSError(errno.ENETUNREACH, "sensitive detail"),
                      ssl.SSLCertVerificationError("sensitive detail")):
            with self.subTest(error=error):
                self.run_step(send_error=error)

    def test_http_errors_and_redirects_never_resubmit(self):
        for status in (301, 307, 400, 401, 403, 404, 408, 409, 422, 429, 500, 502, 503, 504):
            with self.subTest(status=status):
                self.run_step(status)

    def test_missing_or_invalid_configuration_never_connects(self):
        for key in (None, "", "  ", KEY + "\r\nInjected: value"):
            with self.subTest(key=key):
                self.run_step(key=key)
        self.run_step(tag="")

    def test_rerun_never_connects(self):
        self.run_step(attempt="2")
