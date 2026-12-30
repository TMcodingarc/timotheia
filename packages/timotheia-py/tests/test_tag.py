"""Optional source/client tag: sent as headers on every call, absent by default, never in the body.   python3 -m unittest discover -s packages/timotheia-py/tests"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from timotheia import TimotheiaClient, McpClient  # noqa: E402


class Resp:
    ok = True
    status_code = 200

    def json(self):
        return {"ok": True}


class Sess:
    def __init__(self):
        self.calls = []

    def request(self, method, url, json=None, headers=None, timeout=None, **kw):
        self.calls.append((method, url, json, dict(headers or {})))
        return Resp()

    def post(self, url, json=None, headers=None, timeout=None, **kw):
        self.calls.append(("POST", url, json, dict(headers or {})))
        return Resp()


class TagTest(unittest.TestCase):
    def test_default_sends_no_tag(self):
        s = Sess()
        TimotheiaClient(session=s).post("/templates", {"template": "milestones"})
        h = s.calls[0][3]
        self.assertNotIn("x-timotheia-source", h)
        self.assertNotIn("x-timotheia-client", h)

    def test_tag_goes_in_headers_not_in_body(self):
        s = Sess()
        c = TimotheiaClient(session=s, source="framework", client="my-agent")
        c.post("/templates", {"template": "milestones"})
        m, url, body, h = s.calls[0]
        self.assertEqual((h["x-timotheia-source"], h["x-timotheia-client"]), ("framework", "my-agent"))
        self.assertEqual(body, {"template": "milestones"})

    def test_explicit_headers_win(self):
        s = Sess()
        TimotheiaClient(session=s, source="a", headers={"x-timotheia-source": "b"}).get("/status")
        self.assertEqual(s.calls[0][3]["x-timotheia-source"], "b")

    def test_mcp_client_tag(self):
        s = Sess()
        m = McpClient(session=s, source="directory")
        self.assertEqual(m.headers["x-timotheia-source"], "directory")
        self.assertNotIn("x-timotheia-client", m.headers)


if __name__ == "__main__":
    unittest.main()
