// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../TimAgentRegistry.sol";

contract Mock1271 {
    mapping(bytes32 => bool) public okHash;

    function allow(bytes32 h) external {
        okHash[h] = true;
    }

    function isValidSignature(bytes32 h, bytes calldata) external view returns (bytes4) {
        return okHash[h] ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

contract Mock721 {
    mapping(uint256 => address) public ownerOf;

    function set(uint256 id, address o) external {
        ownerOf[id] = o;
    }
}

contract TimAgentRegistryTest is Test {
    TimAgentRegistry reg;
    mapping(address => uint256) pkOf;
    uint64 constant DL = 4_000_000_000;
    uint256 constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    event WalletLinked(uint256 indexed agentId, address indexed walletA, address indexed walletB);
    event AgentDissolved(uint256 indexed agentId);

    function setUp() public {
        reg = new TimAgentRegistry();
        vm.warp(1_800_000_000);
    }

    function _w(uint256 i) internal returns (address a) {
        a = vm.addr(i);
        pkOf[a] = i;
    }

    function _order(address x, address y) internal pure returns (address, address) {
        return x < y ? (x, y) : (y, x);
    }

    function _sign(uint256 pk, bytes32 d) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, d);
        return abi.encodePacked(r, s, v);
    }

    function _digest(address a, address b, uint64 dl) internal view returns (bytes32) {
        return reg.linkDigest(a, b, reg.pairNonce(keccak256(abi.encode(a, b))), dl);
    }

    function _sigsFor(address x, address y, uint64 dl) internal returns (bytes[] memory sigs) {
        (address a, address b) = _order(x, y);
        bytes32 d = _digest(a, b, dl);
        address[] memory others = reg.requiredApprovers(a, b);
        sigs = new bytes[](2 + others.length);
        sigs[0] = _sign(pkOf[a], d);
        sigs[1] = _sign(pkOf[b], d);
        for (uint256 i = 0; i < others.length; i++) sigs[2 + i] = _sign(pkOf[others[i]], d);
    }

    function _link(address x, address y) internal returns (uint256) {
        (address a, address b) = _order(x, y);
        return reg.link(a, b, DL, _sigsFor(x, y, DL));
    }

    function test_link_creates_agent() public {
        address w1 = _w(1);
        address w2 = _w(2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        vm.expectEmit(true, true, true, true);
        emit WalletLinked(1, a, b);
        uint256 id = reg.link(a, b, DL, sigs);
        assertEq(id, 1);
        assertEq(reg.agentOf(w1), 1);
        assertEq(reg.agentOf(w2), 1);
        assertEq(reg.membersOf(1).length, 2);
        assertEq(reg.pairNonce(keccak256(abi.encode(a, b))), 1);
        assertEq(reg.agentCount(), 1);
    }

    function test_duplicate_link_reverts() public {
        address w1 = _w(1);
        address w2 = _w(2);
        _link(w1, w2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        vm.expectRevert(TimAgentRegistry.AlreadyLinked.selector);
        reg.link(a, b, DL, sigs);
    }

    function test_replay_after_unlink_reverts() public {
        address w1 = _w(1);
        address w2 = _w(2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        reg.link(a, b, DL, sigs);
        vm.prank(w1);
        reg.unlink();
        assertEq(reg.agentOf(w1), 0);
        assertEq(reg.agentOf(w2), 0);
        // the very same signatures cannot link the pair again: the pair nonce moved on
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, a));
        reg.link(a, b, DL, sigs);
        // a fresh signature with the new nonce works
        _link(w1, w2);
        assertEq(reg.agentOf(w1), reg.agentOf(w2));
    }

    function test_wrong_signer_reverts() public {
        address w1 = _w(1);
        address w2 = _w(2);
        _w(3);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        bytes32 d = _digest(a, b, DL);
        sigs[1] = _sign(3, d); // not the key of walletB
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, b));
        reg.link(a, b, DL, sigs);
    }

    function test_one_signature_is_not_enough() public {
        address w1 = _w(1);
        address w2 = _w(2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        sigs[1] = sigs[0]; // the same wallet's signature twice
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, b));
        reg.link(a, b, DL, sigs);
        bytes[] memory one = new bytes[](1);
        one[0] = sigs[0];
        vm.expectRevert(TimAgentRegistry.MissingApprovals.selector);
        reg.link(a, b, DL, one);
    }

    function test_signature_for_other_deadline_reverts() public {
        address w1 = _w(1);
        address w2 = _w(2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, a));
        reg.link(a, b, DL + 1, sigs);
    }

    function test_expired_reverts() public {
        address w1 = _w(1);
        address w2 = _w(2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        vm.warp(uint256(DL) + 1);
        vm.expectRevert(TimAgentRegistry.Expired.selector);
        reg.link(a, b, DL, sigs);
    }

    function test_not_canonical_reverts() public {
        address w1 = _w(1);
        address w2 = _w(2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        vm.expectRevert(TimAgentRegistry.NotCanonical.selector);
        reg.link(b, a, DL, sigs);
        vm.expectRevert(TimAgentRegistry.NotCanonical.selector);
        reg.link(a, a, DL, sigs);
    }

    function test_high_s_signature_is_rejected() public {
        address w1 = _w(1);
        address w2 = _w(2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        bytes memory s0 = sigs[0];
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(s0, 32))
            s := mload(add(s0, 64))
            v := byte(0, mload(add(s0, 96)))
        }
        sigs[0] = abi.encodePacked(r, bytes32(N - uint256(s)), v == 27 ? uint8(28) : uint8(27)); // valid curve point, but malleable
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, a));
        reg.link(a, b, DL, sigs);
    }

    function test_join_needs_consent_of_every_member() public {
        address w1 = _w(1);
        address w2 = _w(2);
        address w3 = _w(3);
        _link(w1, w2);
        (address a, address b) = _order(w2, w3);
        // only the two wallets of the new link sign: member w1 did not
        bytes[] memory two = new bytes[](2);
        bytes32 d = _digest(a, b, DL);
        two[0] = _sign(pkOf[a], d);
        two[1] = _sign(pkOf[b], d);
        vm.expectRevert(TimAgentRegistry.MissingApprovals.selector);
        reg.link(a, b, DL, two);
        // a wrong approval is refused
        bytes[] memory three = new bytes[](3);
        three[0] = two[0];
        three[1] = two[1];
        three[2] = _sign(pkOf[w3], d);
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, w1));
        reg.link(a, b, DL, three);
        // with w1's signature it joins
        _link(w2, w3);
        assertEq(reg.agentOf(w3), reg.agentOf(w1));
        assertEq(reg.membersOf(reg.agentOf(w1)).length, 3);
    }

    function test_merge_two_agents() public {
        address w1 = _w(1);
        address w2 = _w(2);
        address w3 = _w(3);
        address w4 = _w(4);
        _link(w1, w2);
        _link(w3, w4);
        uint256 ia = reg.agentOf(w1);
        uint256 ib = reg.agentOf(w3);
        assertTrue(ia != ib);
        _link(w2, w3);
        assertEq(reg.agentOf(w1), reg.agentOf(w4));
        assertEq(reg.membersOf(reg.agentOf(w1)).length, 4);
        uint256 gone = ia == reg.agentOf(w1) ? ib : ia;
        assertEq(reg.membersOf(gone).length, 0);
    }

    function test_max_wallets() public {
        address[] memory w = new address[](9);
        for (uint256 i = 0; i < 9; i++) w[i] = _w(i + 1);
        _link(w[0], w[1]);
        for (uint256 i = 2; i < 8; i++) _link(w[0], w[i]);
        assertEq(reg.membersOf(reg.agentOf(w[0])).length, 8);
        (address a, address b) = _order(w[0], w[8]);
        vm.expectRevert(TimAgentRegistry.TooManyWallets.selector);
        reg.requiredApprovers(a, b);
        bytes[] memory two = new bytes[](2);
        vm.expectRevert(TimAgentRegistry.TooManyWallets.selector);
        reg.link(a, b, DL, two);
    }

    function test_unlink_and_dissolve() public {
        address w1 = _w(1);
        address w2 = _w(2);
        address w3 = _w(3);
        _link(w1, w2);
        _link(w1, w3);
        uint256 id = reg.agentOf(w1);
        vm.prank(w3);
        reg.unlink();
        assertEq(reg.agentOf(w3), 0);
        assertEq(reg.membersOf(id).length, 2);
        // the others keep the agent: nobody else was touched
        assertEq(reg.agentOf(w1), id);
        vm.expectEmit(true, false, false, true);
        emit AgentDissolved(id);
        vm.prank(w2);
        reg.unlink();
        assertEq(reg.agentOf(w1), 0);
        assertEq(reg.membersOf(id).length, 0);
    }

    function test_unlink_not_linked_reverts() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert(TimAgentRegistry.NotLinked.selector);
        reg.unlink();
    }

    function test_nobody_else_can_unlink_a_wallet() public {
        address w1 = _w(1);
        address w2 = _w(2);
        _link(w1, w2);
        vm.prank(address(0xBEEF));
        vm.expectRevert(TimAgentRegistry.NotLinked.selector);
        reg.unlink();
        assertEq(reg.agentOf(w1), reg.agentOf(w2));
    }

    function test_cancel_pending_burns_a_signed_link() public {
        address w1 = _w(1);
        address w2 = _w(2);
        (address a, address b) = _order(w1, w2);
        bytes[] memory sigs = _sigsFor(w1, w2, DL);
        vm.prank(w1);
        reg.cancelPending(w2);
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, a));
        reg.link(a, b, DL, sigs);
        vm.prank(w1);
        vm.expectRevert(TimAgentRegistry.SameWallet.selector);
        reg.cancelPending(w1);
    }

    function test_erc1271_smart_account_can_link() public {
        Mock1271 sm = new Mock1271();
        address smart = address(sm);
        address eoa = _w(1);
        (address a, address b) = _order(smart, eoa);
        bytes32 d = _digest(a, b, DL);
        bytes[] memory sigs = new bytes[](2);
        sigs[a == eoa ? 0 : 1] = _sign(1, d);
        sigs[a == eoa ? 1 : 0] = hex"1234";
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, smart));
        reg.link(a, b, DL, sigs); // the contract has not approved this digest
        sm.allow(d);
        reg.link(a, b, DL, sigs);
        assertEq(reg.agentOf(smart), reg.agentOf(eoa));
    }

    function _setUri(address caller, address[] memory signers, string memory uri) internal {
        uint256 id = reg.agentOf(caller);
        bytes32 d = reg.uriDigest(id, uri, DL);
        bytes[] memory sigs = new bytes[](signers.length);
        for (uint256 i = 0; i < signers.length; i++) sigs[i] = _sign(pkOf[signers[i]], d);
        vm.prank(caller);
        reg.setAgentURI(uri, DL, signers, sigs);
    }

    function test_agent_uri_and_erc8004_binding() public {
        address w1 = _w(1);
        address w2 = _w(2);
        Mock721 nft = new Mock721();
        vm.prank(w1);
        vm.expectRevert(TimAgentRegistry.NotLinked.selector);
        reg.setAgentURI("ipfs://x", DL, new address[](0), new bytes[](0));
        _link(w1, w2);
        uint256 id = reg.agentOf(w1);
        address[] memory sg = new address[](1);
        sg[0] = w1;
        _setUri(w2, sg, "ipfs://card");
        assertEq(reg.agentURI(id), "ipfs://card");
        nft.set(7, w1);
        vm.prank(w2);
        vm.expectRevert(TimAgentRegistry.NotTokenOwner.selector); // w2 does not own token 7
        reg.bindErc8004(address(nft), 7);
        vm.prank(w1);
        reg.bindErc8004(address(nft), 7);
        (address r, uint256 t) = reg.erc8004Of(id);
        assertEq(r, address(nft));
        assertEq(t, 7);
        vm.prank(address(0xBEEF));
        vm.expectRevert(TimAgentRegistry.NotLinked.selector);
        reg.bindErc8004(address(nft), 7);
        // dissolving clears the record
        vm.prank(w1);
        reg.unlink();
        (r, t) = reg.erc8004Of(id);
        assertEq(r, address(0));
        assertEq(bytes(reg.agentURI(id)).length, 0);
    }

    // The same digest is computed by lib/tim-identity.ts (node tests/tim-identity-anchor.cjs): registry 0xabab..ab, chain id 4242.
    function test_digest_matches_typescript_vector() public {
        address at = address(0xABaBaBaBABabABabAbAbABAbABabababaBaBABaB);
        vm.etch(at, address(new TimAgentRegistry()).code);
        vm.chainId(4242);
        bytes32 d = TimAgentRegistry(at).linkDigest(address(uint160(0x1111111111111111111111111111111111111111)), address(uint160(0x2222222222222222222222222222222222222222)), 7, 1900000000);
        assertEq(d, 0xe2df0b92c98a56d1abbb58ce85cf3fe16c5e117efeaa259dd051b47782307739);
    }

    function test_domain_binds_chain_and_contract() public {
        bytes32 d1 = reg.linkDigest(address(1), address(2), 0, DL);
        vm.chainId(999);
        bytes32 d2 = reg.linkDigest(address(1), address(2), 0, DL);
        assertTrue(d1 != d2);
        TimAgentRegistry other = new TimAgentRegistry();
        assertTrue(other.linkDigest(address(1), address(2), 0, DL) != d2);
    }

    // ---- inverted review reproductions (SEC-I1, SEC-I2, SEC-I3 of the independent review)

    // SEC-I1 fixed: an approver (member C of {A, C}) can revoke its own approval of the link (A, B); the old signatures then fail.
    function test_revokeApproval_burns_an_approval_the_approver_gave() public {
        address wa = _w(1);
        address wb = _w(2);
        address wc = _w(3);
        _link(wa, wc); // agent {A, C}
        bytes[] memory sigs = _sigsFor(wa, wb, type(uint64).max);
        (address a, address b) = _order(wa, wb);
        vm.prank(address(0xBEEF));
        vm.expectRevert(TimAgentRegistry.NotApprover.selector);
        reg.revokeApproval(a, b);
        vm.prank(wc);
        reg.revokeApproval(a, b);
        vm.warp(block.timestamp + 365 days);
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, a));
        reg.link(a, b, type(uint64).max, sigs);
        assertEq(reg.agentOf(wb), 0);
        vm.prank(wc);
        vm.expectRevert(TimAgentRegistry.NotCanonical.selector);
        reg.revokeApproval(b, a < b ? a : b);
    }

    // SEC-I3 fixed: one member of three cannot rewrite the URI alone; a strict majority can; a stale or foreign signature does not.
    function test_agent_uri_needs_a_majority_of_members() public {
        address w1 = _w(1);
        address w2 = _w(2);
        address w3 = _w(3);
        _link(w1, w2);
        _link(w1, w3);
        uint256 id = reg.agentOf(w1);
        assertEq(reg.uriThreshold(id), 2);
        vm.prank(w2);
        vm.expectRevert(TimAgentRegistry.MissingApprovals.selector);
        reg.setAgentURI("ipfs://evil", DL, new address[](0), new bytes[](0));
        address[] memory sg = new address[](1);
        sg[0] = w1;
        bytes32 old = reg.uriDigest(id, "ipfs://ok", DL);
        _setUri(w2, sg, "ipfs://ok");
        assertEq(reg.agentURI(id), "ipfs://ok");
        assertEq(reg.uriNonce(id), 1);
        // replay of the same signature fails (nonce moved)
        bytes[] memory sigs = new bytes[](1);
        sigs[0] = _sign(1, old);
        vm.prank(w3);
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, w1));
        reg.setAgentURI("ipfs://ok", DL, sg, sigs);
        // an outsider cannot count as a signer
        address out = _w(9);
        address[] memory so = new address[](1);
        so[0] = out;
        bytes[] memory ss = new bytes[](1);
        ss[0] = _sign(9, reg.uriDigest(id, "ipfs://x", DL));
        vm.prank(w3);
        vm.expectRevert(abi.encodeWithSelector(TimAgentRegistry.BadSignature.selector, out));
        reg.setAgentURI("ipfs://x", DL, so, ss);
        // an expired signature window fails
        vm.warp(uint256(DL) + 1);
        vm.prank(w3);
        vm.expectRevert(TimAgentRegistry.Expired.selector);
        reg.setAgentURI("ipfs://x", DL, new address[](0), new bytes[](0));
    }

    // SEC-I2 fixed: a signer returning a huge payload no longer costs more than a normal failing signer (only 32 bytes are copied).
    function test_1271_return_bomb_is_bounded() public {
        address bomb = address(new RetBomb());
        address eoa = _w(7);
        (address a, address b) = _order(bomb, eoa);
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = new bytes(10);
        sigs[1] = new bytes(10);
        uint256 g0 = gasleft();
        vm.expectRevert();
        reg.link(a, b, DL, sigs);
        assertLt(g0 - gasleft(), 130_000);
    }
}

contract RetBomb {
    fallback() external {
        assembly { revert(0, 60000) }
    }
}
