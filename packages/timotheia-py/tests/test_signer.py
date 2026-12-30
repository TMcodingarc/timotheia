"""timotheia.signer without a network: chain table, pay assets, guard, request and typed-data signatures (vectors from viem).   python3 -m unittest discover -s packages/timotheia-py/tests
The full flows against a mock server and RPC, compared byte for byte with the local MCP on every chain, are in tests/signer-parity.cjs."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

try:
    from timotheia.signer import CHAINS, TimotheiaSignError, TimotheiaWallet, auth_message, chain_of, guard, pay_asset_of, vet
except ImportError:  # eth_account missing
    CHAINS = None

KEY = "0x" + "5e" * 32
ADDR = "0xd8291E50E2e68fb2c70d77cCDc707D291a89f209"


@unittest.skipIf(CHAINS is None, "eth_account is not installed")
class Signer(unittest.TestCase):
    def test_every_registry_chain_resolves_by_key_alias_and_id(self):
        self.assertEqual(list(CHAINS), ["robinhood", "base", "elysium", "arc"])
        for k, c in CHAINS.items():
            self.assertEqual(chain_of(k)["key"], k)
            self.assertEqual(chain_of(str(c["id"]))["key"], k)
        self.assertEqual(chain_of(None)["key"], "robinhood")
        self.assertEqual(chain_of("robinhood-chain")["key"], "robinhood")
        self.assertIsNone(chain_of("solana"))

    def test_pay_assets_follow_the_chain(self):
        self.assertEqual(pay_asset_of(chain_of("robinhood"), "usdg")["token"], CHAINS["robinhood"]["stable"])
        self.assertEqual(pay_asset_of(chain_of("base"), "usdc")["token"], CHAINS["base"]["stable"])
        self.assertEqual(pay_asset_of(chain_of("base"), "eth")["dec"], 18)
        self.assertEqual(pay_asset_of(chain_of("arc"), "usdc")["token"], CHAINS["arc"]["stable"])  # Arc's gas is also called USDC: usdc is the ERC-20
        for k in ("elysium", "arc"):
            with self.assertRaises(TimotheiaSignError):
                pay_asset_of(chain_of(k), "eth")
        with self.assertRaises(TimotheiaSignError):
            pay_asset_of(chain_of("base"), "usdg")

    def test_guard_allows_only_this_chains_contracts(self):
        base, rh = chain_of("base"), chain_of("robinhood")
        call = {"to": base["escrows"][0], "data": "0x" + __import__("eth_utils").keccak(text="cancel(uint256)")[:4].hex() + (5).to_bytes(32, "big").hex(), "value": "0"}
        self.assertEqual(guard(call, base, fn=["cancel"], id=5)["functionName"], "cancel")
        with self.assertRaises(TimotheiaSignError):
            guard(call, rh, fn=["cancel"], id=5)  # Base's escrow is not a contract on Robinhood Chain
        with self.assertRaises(TimotheiaSignError):
            guard(call, base, fn=["cancel"], id=6)
        with self.assertRaises(TimotheiaSignError):
            guard({**call, "value": "1"}, base, fn=["cancel"])
        out = vet({"steps": [{"transaction": call}]}, rh)
        self.assertIn("REFUSED_BY_BULL_MCP", out["steps"][0]["transaction"])

    def test_request_and_typed_signatures_equal_viem(self):
        w = TimotheiaWallet(KEY, chain="elysium", rpc="http://127.0.0.1:1")
        self.assertEqual(w.address, ADDR)
        msg = auth_message("post", "/api/v1/quotes/q1/consent", "1765650000000", "")
        self.assertEqual(msg, "Bull API\nPOST /api/v1/quotes/q1/consent\n1765650000000\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        self.assertEqual(w.sign_message("Bull API\nPOST /api/v1/quotes/q1/consent\n1765650000000\n" + "ab" * 32),
                         "0x5a81a268033a4029a0c8f6bec836d966d010c9956c4cb37fe7fdd04e6b6439853e4602c7be5c668239f375bac2673a497ca0ec21a4e59913712ff4fa742dc0fd1b")
        fund_types = {"Fund": [{"name": "id", "type": "uint256"}, {"name": "seller", "type": "address"}, {"name": "sellToken", "type": "address"}, {"name": "sellAmount", "type": "uint256"}, {"name": "permitDeadline", "type": "uint256"}]}
        sig = w.sign_typed({"name": "BullEscrow", "version": "5", "chainId": 99901, "verifyingContract": "0xa9b958cfbbdbdbe2d4c34e42637acd8f9ba89ea3"}, fund_types, "Fund",
                           {"id": 7, "seller": ADDR, "sellToken": "0x" + "70" * 20, "sellAmount": 10 ** 21, "permitDeadline": 1765653600})
        self.assertEqual(sig, "0x85d48c0382858dbe744f157b3e433e93e51fca7e0ce169770b55c685a4c37f892759f0e42c77501909e8f537237293019de5f6f639db7331b7e4b73aa675331c1b")

    def test_bad_key_and_unknown_chain_are_refused(self):
        with self.assertRaises(TimotheiaSignError):
            TimotheiaWallet("0x1234")
        with self.assertRaises(TimotheiaSignError):
            TimotheiaWallet(KEY, chain="near")


if __name__ == "__main__":
    unittest.main()
