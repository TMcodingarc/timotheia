// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../BullVesting.sol";
import "./V5Mocks.sol";

/// v5: the fee quote is single-use and binds the beneficiary (and the whole schedule); token quirks cannot revert a claim.
contract BullVestingV5Test is Test {
    BullVesting v;
    OddToken tok;
    address creator = address(0xA1);
    address ben = address(0xB2);
    address treasury = address(0x7EA);
    uint256 signerPk = 0xA11CE;
    address signer = vm.addr(signerPk);

    function setUp() public {
        v = new BullVesting(treasury, signer);
        tok = new OddToken();
        tok.mint(creator, 1_000e18);
        vm.deal(creator, 10 ether);
        vm.prank(creator);
        tok.approve(address(v), type(uint256).max);
    }

    function _p(address beneficiary) internal view returns (BullVesting.Params memory p) {
        p.token = address(tok); p.beneficiary = beneficiary; p.amount = 100e18; p.start = 0; p.cliffSecs = 0; p.durationSecs = 100; p.stepSecs = 0;
    }

    function _quote(BullVesting.Params memory p, address from, uint256 fee) internal view returns (BullVesting.Quote memory q) {
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes32 h = keccak256(abi.encode(block.chainid, address(v), from, keccak256(abi.encode(p)), fee, exp));
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(signerPk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)));
        q = BullVesting.Quote(fee, exp, abi.encodePacked(r, s, vv));
    }

    function testQuoteWorksOnce() public {
        BullVesting.Params memory p = _p(ben);
        BullVesting.Quote memory q = _quote(p, creator, 0.01 ether);
        vm.prank(creator); v.createLock{value: 0.01 ether}(p, q);
        vm.prank(creator);
        vm.expectRevert(BullVesting.BadQuote.selector);
        v.createLock{value: 0.01 ether}(p, q);
        assertEq(treasury.balance, 0.01 ether);
    }

    function testQuoteBindsTheBeneficiary() public {
        BullVesting.Params memory p = _p(ben);
        BullVesting.Quote memory q = _quote(p, creator, 0.01 ether);
        p.beneficiary = address(0xBAD);
        vm.prank(creator);
        vm.expectRevert(BullVesting.BadQuote.selector);
        v.createLock{value: 0.01 ether}(p, q);
    }

    function testQuoteBindsTheSchedule() public {
        BullVesting.Params memory p = _p(ben);
        BullVesting.Quote memory q = _quote(p, creator, 0.01 ether);
        p.durationSecs = 1;
        vm.prank(creator);
        vm.expectRevert(BullVesting.BadQuote.selector);
        v.createLock{value: 0.01 ether}(p, q);
    }

    function testQuoteBindsTheCreator() public {
        BullVesting.Params memory p = _p(ben);
        BullVesting.Quote memory q = _quote(p, creator, 0.01 ether);
        vm.deal(address(0xC5), 1 ether);
        vm.prank(address(0xC5));
        vm.expectRevert(BullVesting.BadQuote.selector);
        v.createLock{value: 0.01 ether}(p, q);
    }

    function _lock() internal returns (uint256 id) {
        BullVesting.Params memory p = _p(ben);
        BullVesting.Quote memory q = _quote(p, creator, 0);
        vm.prank(creator);
        id = v.createLock(p, q);
    }

    function testClaimPaysAndMalformedReturnDataIsFine() public {
        uint256 id = _lock();
        tok.setMode(1);
        vm.warp(block.timestamp + 50);
        v.claim(id);
        assertEq(tok.balanceOf(ben), 50e18);
    }

    /// A token that says "true" without moving tokens must not mark the lock as claimed.
    function testLyingTokenDoesNotCountAsClaimed() public {
        uint256 id = _lock();
        tok.setMode(2);
        vm.warp(block.timestamp + 50);
        vm.expectRevert(BullVesting.TransferFailed.selector);
        v.claim(id);
        assertEq(v.locks(id).claimed, 0);
        tok.setMode(0);
        v.claim(id);
        assertEq(tok.balanceOf(ben), 50e18);
    }
    /// The fee ceiling follows the chain like Agreement and Stream: 0.5 native unit, 500 on Arc (5042) and Elysium (99901).
    function testMaxFeeFollowsChain() public {
        assertEq(v.MAX_FEE(), 0.5 ether);
        vm.chainId(5042);
        BullVesting arc = new BullVesting(treasury, signer);
        assertEq(arc.MAX_FEE(), 500 ether);
        vm.chainId(99901);
        assertEq(new BullVesting(treasury, signer).MAX_FEE(), 500 ether);
        vm.chainId(8453);
        assertEq(new BullVesting(treasury, signer).MAX_FEE(), 0.5 ether);
    }
}
