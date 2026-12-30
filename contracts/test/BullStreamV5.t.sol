// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../BullStream.sol";
import "./V5Mocks.sol";

/// v5: payouts never revert on token quirks, and a token that does not really move the amount is credited.
contract BullStreamV5Test is Test {
    BullStream st;
    OddToken tok;
    address payer = address(0xA1);
    address payee = address(0xB2);
    address other = address(0xC4);
    address treasury = address(0x7EA);
    uint256 signerPk = 0xA11CE;
    address signer = vm.addr(signerPk);

    function setUp() public {
        st = new BullStream(treasury, signer);
        tok = new OddToken();
        tok.mint(payer, 1_000_000e18);
        vm.prank(payer);
        tok.approve(address(st), type(uint256).max);
    }

    function _create() internal returns (uint256 id) {
        BullStream.Params memory p;
        p.payee = payee; p.asset = address(tok); p.amount = 100e18; p.durationSecs = 100;
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes32 h = keccak256(abi.encode(block.chainid, address(st), payer, p.payee, p.arbiter, p.asset, p.amount, p.start, p.durationSecs, uint256(0), exp));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)));
        BullStream.Quote memory q = BullStream.Quote(0, exp, abi.encodePacked(r, s, v));
        vm.prank(payer);
        id = st.createStream(p, q);
    }

    /// #1881: malformed return data (tokens did move) must not kill withdraw or cancel.
    function testMalformedReturnDataDoesNotBlockWithdrawOrCancel() public {
        uint256 id = _create();
        tok.setMode(1);
        vm.warp(block.timestamp + 40);
        st.withdraw(id);
        assertEq(tok.balanceOf(payee), 40e18);
        vm.warp(block.timestamp + 10);
        vm.prank(payer);
        st.cancel(id);
        assertEq(tok.balanceOf(payee), 50e18);
        assertEq(tok.balanceOf(payer), 1_000_000e18 - 50e18);
        assertEq(st.owed(address(tok), payee), 0);
    }

    /// #936: "true" without a transfer is credited, so the stream is not marked paid while the tokens are still here.
    function testLyingTokenIsCreditedNotPaid() public {
        uint256 id = _create();
        tok.setMode(2);
        vm.warp(block.timestamp + 40);
        st.withdraw(id);
        assertEq(tok.balanceOf(payee), 0);
        assertEq(st.owed(address(tok), payee), 40e18);
        vm.prank(payee);
        vm.expectRevert(BullStream.TransferFailed.selector);
        st.claim(address(tok));
        assertEq(st.owed(address(tok), payee), 40e18);
        tok.setMode(0);
        vm.prank(payee);
        st.claim(address(tok));
        assertEq(tok.balanceOf(payee), 40e18);
    }

    function testBlockedPayeeClaimsToAnotherWallet() public {
        uint256 id = _create();
        tok.setBlocked(payee, true);
        vm.warp(block.timestamp + 100);
        st.withdraw(id);
        assertEq(st.owed(address(tok), payee), 100e18);
        vm.prank(payee);
        st.claimTo(address(tok), other);
        assertEq(tok.balanceOf(other), 100e18);
    }
}
