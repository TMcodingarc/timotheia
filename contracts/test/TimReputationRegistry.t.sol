// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../TimReputationRegistry.sol";

contract TimReputationRegistryTest is Test {
    TimReputationRegistry reg;
    address owner = address(0xA0);
    address anchorer = address(0xA1);
    address stranger = address(0xBAD);
    bytes32 constant RB = keccak256("tim-rep-1");

    bytes32[4] leaves;
    bytes32 n01; bytes32 n23; bytes32 root;

    function _node(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a <= b ? keccak256(abi.encodePacked(bytes1(0x01), a, b)) : keccak256(abi.encodePacked(bytes1(0x01), b, a));
    }

    function setUp() public {
        reg = new TimReputationRegistry(owner, anchorer);
        vm.prank(owner);
        reg.registerRulebook(RB, keccak256("spec"), "ipfs://spec");
        for (uint256 i = 0; i < 4; i++) leaves[i] = reg.leafOf(bytes32(uint256(i + 1)), keccak256(abi.encode("facts", i)));
        n01 = _node(leaves[0], leaves[1]);
        n23 = _node(leaves[2], leaves[3]);
        root = _node(n01, n23);
    }

    function _post(uint64 epoch) internal {
        vm.prank(anchorer);
        reg.postAnchor(RB, epoch, root, keccak256("links"), keccak256("bonds"), 4, "ipfs://snap");
    }

    function test_post_and_verify_every_leaf() public {
        _post(1);
        bytes32[] memory p = new bytes32[](2);
        p[0] = leaves[1]; p[1] = n23;
        assertTrue(reg.verifyScore(RB, 1, bytes32(uint256(1)), keccak256(abi.encode("facts", uint256(0))), p));
        p[0] = leaves[3]; p[1] = n01;
        assertTrue(reg.verifyScore(RB, 1, bytes32(uint256(3)), keccak256(abi.encode("facts", uint256(2))), _p2(leaves[3], n01)));
        p[0] = leaves[0]; p[1] = n23;
        assertTrue(reg.verifyScore(RB, 1, bytes32(uint256(2)), keccak256(abi.encode("facts", uint256(1))), p));
    }

    function _p2(bytes32 a, bytes32 b) internal pure returns (bytes32[] memory p) { p = new bytes32[](2); p[0] = a; p[1] = b; }

    function test_wrong_facts_or_agent_fail() public {
        _post(1);
        bytes32[] memory p = _p2(leaves[1], n23);
        assertFalse(reg.verifyScore(RB, 1, bytes32(uint256(1)), keccak256("other facts"), p));
        assertFalse(reg.verifyScore(RB, 1, bytes32(uint256(9)), keccak256(abi.encode("facts", uint256(0))), p));
        assertFalse(reg.verifyScore(RB, 2, bytes32(uint256(1)), keccak256(abi.encode("facts", uint256(0))), p)); // no such epoch: root is zero
    }

    function test_leaf_is_domain_separated_from_a_node() public {
        _post(1);
        // an interior node presented as a leaf with an empty proof must not verify against the root of a different level
        bytes32[] memory empty = new bytes32[](0);
        assertFalse(reg.verifyScore(RB, 1, n01, bytes32(0), empty));
        assertEq(reg.leafOf(bytes32(uint256(1)), bytes32(uint256(2))), keccak256(abi.encodePacked(bytes1(0x00), bytes32(uint256(1)), bytes32(uint256(2)))));
    }

    function test_proof_longer_than_max_is_false() public {
        _post(1);
        bytes32[] memory p = new bytes32[](65);
        assertFalse(reg.verifyScore(RB, 1, bytes32(uint256(1)), bytes32(0), p));
    }

    function test_only_anchorer_posts() public {
        vm.prank(stranger);
        vm.expectRevert("not anchorer");
        reg.postAnchor(RB, 1, root, 0, 0, 4, "");
        vm.prank(owner);
        vm.expectRevert("not anchorer"); // the owner is not the anchorer
        reg.postAnchor(RB, 1, root, 0, 0, 4, "");
    }

    function test_unknown_rulebook_empty_root_and_epoch_order() public {
        vm.startPrank(anchorer);
        vm.expectRevert("unknown rulebook");
        reg.postAnchor(keccak256("nope"), 1, root, 0, 0, 4, "");
        vm.expectRevert("empty root");
        reg.postAnchor(RB, 1, bytes32(0), 0, 0, 4, "");
        vm.expectRevert("epoch not next");
        reg.postAnchor(RB, 5, root, 0, 0, 4, ""); // no jump ahead
        reg.postAnchor(RB, 1, root, 0, 0, 4, "");
        vm.expectRevert("epoch not next");
        reg.postAnchor(RB, 1, root, 0, 0, 4, ""); // write-once
        vm.expectRevert("epoch not next");
        reg.postAnchor(RB, 3, root, 0, 0, 4, ""); // no gap
        reg.postAnchor(RB, 2, root, 0, 0, 4, "");
        vm.stopPrank();
        assertEq(reg.latestEpoch(RB), 2);
    }

    // review R-C1 (inverted): a compromised anchorer key cannot jump the epoch counter to the maximum and freeze the rulebook.
    function test_R_C1_epoch_jump_is_refused_and_the_rulebook_stays_usable() public {
        vm.prank(anchorer);
        vm.expectRevert("epoch not next");
        reg.postAnchor(RB, type(uint64).max, root, 0, 0, 1, "");
        _post(1);
        assertEq(reg.latestEpoch(RB), 1);
    }

    function test_anchor_is_write_once_and_readable() public {
        _post(1);
        _post(2);
        _post(3);
        TimReputationRegistry.Anchor memory a = reg.anchorOf(RB, 3);
        assertEq(a.scoreRoot, root);
        assertEq(a.leafCount, 4);
        assertEq(a.postedAt, block.timestamp);
        vm.prank(anchorer);
        vm.expectRevert("epoch not next");
        reg.postAnchor(RB, 3, keccak256("different"), 0, 0, 1, "");
        assertEq(reg.anchorOf(RB, 3).scoreRoot, root);
    }

    function test_rulebook_is_write_once_and_owner_only() public {
        vm.prank(owner);
        vm.expectRevert("rulebook exists");
        reg.registerRulebook(RB, keccak256("spec2"), "x");
        vm.prank(stranger);
        vm.expectRevert("not owner");
        reg.registerRulebook(keccak256("tim-rep-2"), keccak256("s"), "x");
        vm.prank(owner);
        vm.expectRevert("empty");
        reg.registerRulebook(bytes32(0), keccak256("s"), "x");
        assertEq(reg.rulebookOf(RB).specHash, keccak256("spec"));
    }

    function test_challenge_counts_and_requires_a_different_root() public {
        _post(1);
        vm.prank(stranger);
        vm.expectRevert("same root");
        reg.challenge(RB, 1, root, "u");
        vm.prank(stranger);
        vm.expectRevert("no anchor");
        reg.challenge(RB, 2, keccak256("x"), "u");
        vm.prank(stranger);
        reg.challenge(RB, 1, keccak256("recomputed"), "ipfs://evidence");
        vm.prank(address(0xC0FFEE));
        reg.challenge(RB, 1, keccak256("recomputed2"), "ipfs://evidence2");
        assertEq(reg.challengeCount(RB, 1), 2);
        assertEq(reg.anchorOf(RB, 1).scoreRoot, root); // a challenge never changes an anchor
    }

    function test_freshness() public {
        assertFalse(reg.isFresh(RB, 1 days));
        _post(1);
        assertTrue(reg.isFresh(RB, 1 days));
        vm.warp(block.timestamp + 2 days);
        assertFalse(reg.isFresh(RB, 1 days));
        assertTrue(reg.isFresh(RB, 3 days));
    }

    function test_ownership_two_step_and_anchorer_rotation() public {
        vm.prank(stranger);
        vm.expectRevert("not owner");
        reg.setAnchorer(stranger);
        vm.prank(owner);
        reg.setAnchorer(address(0xA2));
        _expectNotAnchorer(anchorer);
        vm.prank(owner);
        reg.transferOwnership(stranger);
        assertEq(reg.owner(), owner);
        vm.prank(address(0x1234));
        vm.expectRevert("not pending owner");
        reg.acceptOwnership();
        vm.prank(stranger);
        reg.acceptOwnership();
        assertEq(reg.owner(), stranger);
        vm.prank(owner);
        vm.expectRevert("not owner");
        reg.setAnchorer(owner);
    }

    function _expectNotAnchorer(address who) internal {
        vm.prank(who);
        vm.expectRevert("not anchorer");
        reg.postAnchor(RB, 1, root, 0, 0, 1, "");
    }

    function test_constructor_rejects_zero_addresses() public {
        vm.expectRevert("zero address");
        new TimReputationRegistry(address(0), anchorer);
        vm.expectRevert("zero address");
        new TimReputationRegistry(owner, address(0));
    }

    function test_links_and_bonds_roots_verify_separately() public {
        bytes32 lroot = reg.leafOf(bytes32(uint256(7)), keccak256("links-of-7"));
        bytes32 broot = reg.leafOf(bytes32(uint256(7)), keccak256("bonds-of-7"));
        vm.prank(anchorer);
        reg.postAnchor(RB, 1, root, lroot, broot, 4, "");
        bytes32[] memory empty = new bytes32[](0);
        assertTrue(reg.verifyLinks(RB, 1, bytes32(uint256(7)), keccak256("links-of-7"), empty));
        assertTrue(reg.verifyBonds(RB, 1, bytes32(uint256(7)), keccak256("bonds-of-7"), empty));
        assertFalse(reg.verifyLinks(RB, 1, bytes32(uint256(7)), keccak256("bonds-of-7"), empty));
    }

    /// Pinned values computed by lib/timrep.ts (tests/timrep.cjs checks the same constants): the contract and the off-chain scorer build the same tree byte for byte.
    function test_pinned_cross_implementation_vectors() public view {
        bytes32 l12 = reg.leafOf(bytes32(uint256(1)), bytes32(uint256(2)));
        bytes32 l34 = reg.leafOf(bytes32(uint256(3)), bytes32(uint256(4)));
        assertEq(l12, 0xf08fd8860b9467156f3947e4270748a83c6966d43dd5cb94162189af575662d7);
        assertEq(l34, 0xbf911900795c617010eddba8019fbeb09566bd227a18c05b3151b18e7f28a1c4);
        assertEq(_node(l12, l34), 0x3008185274c6e2251353f30795e7d7fc1ab20605909d24febfbaf4f9959f0a7e);
    }
}
