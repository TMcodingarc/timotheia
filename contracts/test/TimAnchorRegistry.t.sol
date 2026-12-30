// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../TimAnchorRegistry.sol";

contract TimAnchorRegistryTest is Test {
    TimAnchorRegistry reg;
    address owner = address(0xA11CE);
    address anchorer = address(0xB0B);
    address other = address(0xC0DE);
    string constant SCHEMA = "string chain,string contract,string dealId,string payer,string payee,string asset,string amount,string txHash,string releaseType,uint64 timestamp,bytes32 receiptDigest";
    // Vectors produced by lib/tim-anchor.ts (node tests/tim-identity-anchor.cjs): leaves 0x..01 .. 0x..05 (32-byte digests).
    bytes32 constant ROOT5 = 0xbe475d614c6f17d4167ef13564e01aa65b3342ad15341e797051088abdcae0cc;
    bytes32 constant SCHEMA_UID = 0x046357bd24ced78aa8f32ed837320064f6ff936e7d7b36a439d02a6e31e1d631;
    bytes32 schema;

    event RootAnchored(address indexed anchorer, bytes32 indexed schema, uint64 indexed epoch, bytes32 root, uint64 count, string uri);

    function setUp() public {
        reg = new TimAnchorRegistry(owner);
        vm.startPrank(owner);
        schema = reg.registerSchema(SCHEMA);
        reg.setAnchorer(anchorer, true);
        vm.stopPrank();
    }

    function _proof1() internal pure returns (bytes32[] memory p) {
        p = new bytes32[](3);
        p[0] = 0x102d32bbf268e4831bedd5f118879bf290b1ba928e19a31048bd8e73f23a57b2;
        p[1] = 0xca5ef9b77c37eed3e99272d26512fc2a819b7aa8c21144116c22e710ddeb320e;
        p[2] = 0x2cc7367a29bad3c8965df7a9f14083de6f087535962c9c8c1f932b858819863d;
    }

    function _proof5() internal pure returns (bytes32[] memory p) {
        p = new bytes32[](1);
        p[0] = 0xd3c709ada3c8b6afb5f54609138a05459d8cd0b211b79e1e6b432431983a2218;
    }

    function test_schema_uid_matches_eas_formula_and_typescript() public view {
        assertEq(schema, SCHEMA_UID);
        assertEq(schema, keccak256(abi.encodePacked(SCHEMA, address(0), false)));
        assertEq(reg.schemaOf(schema), SCHEMA);
    }

    function test_anchor_and_verify_inclusion() public {
        vm.expectEmit(true, true, true, true);
        emit RootAnchored(anchorer, schema, 1, ROOT5, 5, "ipfs://batch1");
        vm.prank(anchorer);
        reg.anchor(schema, 1, ROOT5, 5, "ipfs://batch1");
        (bytes32 root, uint64 count, uint64 at) = reg.anchorOf(anchorer, schema, 1);
        assertEq(root, ROOT5);
        assertEq(count, 5);
        assertEq(at, uint64(block.timestamp));
        assertTrue(reg.verifyInclusion(anchorer, schema, 1, bytes32(uint256(1)), _proof1()));
        assertTrue(reg.verifyInclusion(anchorer, schema, 1, bytes32(uint256(5)), _proof5())); // the odd leaf carried up
    }

    function test_wrong_leaf_proof_or_anchorer_is_not_included() public {
        vm.prank(anchorer);
        reg.anchor(schema, 1, ROOT5, 5, "");
        assertFalse(reg.verifyInclusion(anchorer, schema, 1, bytes32(uint256(2)), _proof1())); // proof of another leaf
        assertFalse(reg.verifyInclusion(anchorer, schema, 1, bytes32(uint256(6)), _proof5()));
        assertFalse(reg.verifyInclusion(anchorer, schema, 2, bytes32(uint256(1)), _proof1())); // epoch never anchored
        assertFalse(reg.verifyInclusion(other, schema, 1, bytes32(uint256(1)), _proof1())); // other anchorer
        // a leaf hash is not a valid leaf: the 0x00 / 0x01 prefixes separate leaves from inner nodes
        assertFalse(reg.verifyInclusion(anchorer, schema, 1, reg.leafHash(bytes32(uint256(1))), _proof1()));
    }

    function test_root_cannot_be_overwritten() public {
        vm.startPrank(anchorer);
        reg.anchor(schema, 1, ROOT5, 5, "");
        vm.expectRevert(TimAnchorRegistry.AlreadyAnchored.selector);
        reg.anchor(schema, 1, bytes32(uint256(0xdead)), 1, "");
        vm.expectRevert(TimAnchorRegistry.AlreadyAnchored.selector);
        reg.anchor(schema, 1, ROOT5, 5, "");
        vm.stopPrank();
        (bytes32 root,,) = reg.anchorOf(anchorer, schema, 1);
        assertEq(root, ROOT5);
    }

    function test_two_anchorers_do_not_collide() public {
        vm.prank(owner);
        reg.setAnchorer(other, true);
        vm.prank(anchorer);
        reg.anchor(schema, 1, ROOT5, 5, "");
        vm.prank(other);
        reg.anchor(schema, 1, bytes32(uint256(0xbeef)), 1, "");
        (bytes32 r1,,) = reg.anchorOf(anchorer, schema, 1);
        (bytes32 r2,,) = reg.anchorOf(other, schema, 1);
        assertEq(r1, ROOT5);
        assertEq(r2, bytes32(uint256(0xbeef)));
    }

    function test_access_control() public {
        vm.prank(other);
        vm.expectRevert(TimAnchorRegistry.NotAnchorer.selector);
        reg.anchor(schema, 1, ROOT5, 5, "");
        vm.prank(other);
        vm.expectRevert(TimAnchorRegistry.NotOwner.selector);
        reg.setAnchorer(other, true);
        vm.prank(other);
        vm.expectRevert(TimAnchorRegistry.NotOwner.selector);
        reg.registerSchema("uint8 x");
        vm.prank(anchorer);
        vm.expectRevert(TimAnchorRegistry.NotOwner.selector);
        reg.transferOwnership(anchorer);
        // a removed anchorer can no longer anchor
        vm.prank(owner);
        reg.setAnchorer(anchorer, false);
        vm.prank(anchorer);
        vm.expectRevert(TimAnchorRegistry.NotAnchorer.selector);
        reg.anchor(schema, 1, ROOT5, 5, "");
    }

    function test_input_checks() public {
        vm.startPrank(anchorer);
        vm.expectRevert(TimAnchorRegistry.UnknownSchema.selector);
        reg.anchor(bytes32(uint256(1)), 1, ROOT5, 5, "");
        vm.expectRevert(TimAnchorRegistry.EmptyRoot.selector);
        reg.anchor(schema, 1, bytes32(0), 5, "");
        vm.expectRevert(TimAnchorRegistry.EmptyBatch.selector);
        reg.anchor(schema, 1, ROOT5, 0, "");
        vm.stopPrank();
        vm.prank(owner);
        vm.expectRevert(TimAnchorRegistry.SchemaExists.selector);
        reg.registerSchema(SCHEMA);
    }

    function test_two_step_ownership() public {
        vm.prank(owner);
        reg.transferOwnership(other);
        assertEq(reg.owner(), owner); // not yet
        vm.prank(anchorer);
        vm.expectRevert(TimAnchorRegistry.NotOwner.selector);
        reg.acceptOwnership();
        vm.prank(other);
        reg.acceptOwnership();
        assertEq(reg.owner(), other);
        assertEq(reg.pendingOwner(), address(0));
        vm.prank(owner);
        vm.expectRevert(TimAnchorRegistry.NotOwner.selector);
        reg.setAnchorer(owner, true);
    }

    function test_constructor_rejects_zero_owner() public {
        vm.expectRevert(TimAnchorRegistry.ZeroAddress.selector);
        new TimAnchorRegistry(address(0));
    }

    // SEC-A1 mitigation: lastEpoch is readable so the sealer continues after the highest epoch on chain.
    function test_lastEpoch_tracks_the_highest_epoch() public {
        assertEq(reg.lastEpoch(anchorer, schema), 0);
        vm.startPrank(anchorer);
        reg.anchor(schema, 1, keccak256("a"), 1, "");
        reg.anchor(schema, 2, keccak256("b"), 1, "");
        reg.anchor(schema, 3, keccak256("c"), 1, "");
        vm.stopPrank();
        assertEq(reg.lastEpoch(anchorer, schema), 3);
        assertEq(reg.lastEpoch(other, schema), 0);
    }

    // SEC-A2 fixed: ownership cannot be offered to the zero address.
    function test_transfer_to_zero_reverts() public {
        vm.prank(owner);
        vm.expectRevert(TimAnchorRegistry.ZeroAddress.selector);
        reg.transferOwnership(address(0));
    }
}
