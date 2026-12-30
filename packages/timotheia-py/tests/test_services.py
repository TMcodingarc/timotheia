"""ServiceDirectory against a fake client (no network).   python3 -m unittest discover -s packages/timotheia-py/tests"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from timotheia import TimotheiaError  # noqa: E402
from timotheia.services import ServiceDirectory  # noqa: E402


class Fake:
    def __init__(self, text=None):
        self.calls, self.text = [], text

    def get(self, path):
        self.calls.append(("GET", path, None))
        return {"services": [], "path": path}

    def post(self, path, body=None):
        self.calls.append(("POST", path, body))
        if path == "/services/message":
            return {"message": self.text if self.text is not None else "Bull service listing v1\naction: %s\nwallet (evm): %s\nlistingsHash: x\nnonce: %s\nissuedAt: 1\nhost: www.bull.family" % (body["action"], body["wallet"], body["nonce"])}
        return {"listed": True}


class Signer:
    address = "0x" + "ab" * 20

    def __init__(self):
        self.signed = []

    def sign_message(self, text):
        self.signed.append(text)
        return "0x" + "11" * 65


class T(unittest.TestCase):
    def test_find_builds_query(self):
        c = Fake()
        r = ServiceDirectory(c).find_service(capability="data", maxPrice=1, buyerChains="base,solana", q=None)
        self.assertEqual(c.calls[0][1], "/services?capability=data&maxPrice=1&buyerChains=base%2Csolana")
        self.assertEqual(r["path"], c.calls[0][1])

    def test_put_signs_exact_text(self):
        c, s = Fake(), Signer()
        ServiceDirectory(c).list_service(s, [{"id": "x"}])
        self.assertEqual(len(s.signed), 1)
        self.assertEqual(c.calls[-1][1], "/services")
        self.assertEqual(c.calls[-1][2]["signature"], "0x" + "11" * 65)
        self.assertEqual(c.calls[-1][2]["listings"], [{"id": "x"}])

    def test_refuses_foreign_text(self):
        c, s = Fake("Bull service listing v1\naction: put\nwallet (evm): 0x00\nnonce: OTHER\n"), Signer()
        with self.assertRaises(TimotheiaError):
            ServiceDirectory(c).list_service(s, [{"id": "x"}])
        self.assertEqual(s.signed, [])

    def test_delete(self):
        c, s = Fake(), Signer()
        ServiceDirectory(c).delete_service(s)
        self.assertNotIn("listings", c.calls[-1][2])
        self.assertEqual(c.calls[-1][2]["action"], "delete")


if __name__ == "__main__":
    unittest.main()
