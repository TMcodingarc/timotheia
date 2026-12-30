// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../BullAgreement.sol";
import "./V5Mocks.sol";

/// v5: release/refund can never be locked by a failed payout; held conditions are continuous and release after the hold.
contract BullAgreementV5Test is Test {
    BullAgreement agr;
    OddToken tok;
    address payer = address(0xA1);
    address payee = address(0xB2);
    address other = address(0xC4);
    address treasury = address(0x7EA);
    uint256 signerPk = 0xA11CE;
    address signer = vm.addr(signerPk);

    function setUp() public {
        agr = new BullAgreement(treasury, signer, address(0xE5C0));
        tok = new OddToken();
        vm.deal(payer, 100 ether);
        tok.mint(payer, 1_000 ether);
        vm.prank(payer);
        tok.approve(address(agr), type(uint256).max);
    }

    // ---- helpers ----

    function _time(uint256 at) internal pure returns (BullAgreement.Condition[] memory cs) {
        cs = new BullAgreement.Condition[](1);
        cs[0] = BullAgreement.Condition(BullAgreement.Kind.TimeAfter, address(0), "", at);
    }

    function _params(address to, address asset, uint256 amount, BullAgreement.Condition[] memory cs) internal view returns (BullAgreement.Params memory p) {
        p.payee = to; p.asset = asset; p.amount = amount; p.expiry = uint64(block.timestamp + 3 days); p.termsHash = keccak256("terms"); p.conditions = cs;
    }

    function _quote(BullAgreement.Params memory p, address from) internal view returns (BullAgreement.Quote memory q) {
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes memory b = abi.encode(block.chainid, address(agr), from, p.payee, p.asset, p.amount);
        b = bytes.concat(b, abi.encode(p.expiry, p.termsHash, keccak256(abi.encode(p.conditions)), uint256(0), exp));
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(b)));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(signerPk, digest);
        q = BullAgreement.Quote(0, exp, abi.encodePacked(r, sg, v));
    }

    function _createTok(address to, BullAgreement.Condition[] memory cs) internal returns (uint256 id) {
        BullAgreement.Params memory p = _params(to, address(tok), 100 ether, cs);
        BullAgreement.Quote memory q = _quote(p, payer);
        vm.prank(payer);
        id = agr.createAgreement(p, q);
    }

    function _createEth(address to, BullAgreement.Condition[] memory cs) internal returns (uint256 id) {
        BullAgreement.Params memory p = _params(to, address(0), 1 ether, cs);
        BullAgreement.Quote memory q = _quote(p, payer);
        vm.prank(payer);
        id = agr.createAgreement{value: 1 ether}(p, q);
    }

    // ---- release/refund never lock (#1720, #1881, #936, ETH receivers) ----

    function testReleaseToBlockedTokenPayeeCreditsAndClaimWorks() public {
        uint256 id = _createTok(payee, _time(block.timestamp));
        tok.setBlocked(payee, true);
        agr.release(id);                                   // must not revert
        assertEq(uint8(agr.agreement(id).status), uint8(BullAgreement.Status.Released));
        assertEq(agr.owed(address(tok), payee), 100 ether);
        assertEq(tok.balanceOf(address(agr)), 100 ether);  // still held, nothing lost
        vm.prank(payee);
        vm.expectRevert(BullAgreement.TransferFailed.selector);
        agr.claim(address(tok));                           // still blocked: clean revert, credit intact
        assertEq(agr.owed(address(tok), payee), 100 ether);
        tok.setBlocked(payee, false);
        vm.prank(payee);
        agr.claim(address(tok));
        assertEq(tok.balanceOf(payee), 100 ether);
        assertEq(agr.owed(address(tok), payee), 0);
    }

    function testBlockedPayeeCanClaimToAnotherWallet() public {
        uint256 id = _createTok(payee, _time(block.timestamp));
        tok.setBlocked(payee, true);
        agr.release(id);
        vm.prank(payee);
        agr.claimTo(address(tok), other);
        assertEq(tok.balanceOf(other), 100 ether);
        assertEq(agr.owed(address(tok), payee), 0);
    }

    function testClaimToZeroAddressReverts() public {
        vm.prank(payee);
        vm.expectRevert(BullAgreement.BadInput.selector);
        agr.claimTo(address(0), address(0));
    }

    function testClaimNothingReverts() public {
        vm.prank(payee);
        vm.expectRevert(BullAgreement.BadState.selector);
        agr.claim(address(tok));
    }

    function testRefundToBlockedPayerCreditsInsteadOfReverting() public {
        uint256 id = _createTok(payee, _time(block.timestamp + 10 days)); // never met before the expiry
        tok.setBlocked(payer, true);
        vm.warp(block.timestamp + 4 days);
        agr.refund(id);                                    // must not revert
        assertEq(uint8(agr.agreement(id).status), uint8(BullAgreement.Status.Refunded));
        assertEq(agr.owed(address(tok), payer), 100 ether);
        tok.setBlocked(payer, false);
        vm.prank(payer);
        agr.claim(address(tok));
        assertEq(tok.balanceOf(payer), 1_000 ether);
    }

    /// #1881: a token that moves the tokens but answers with malformed return data must not kill release.
    function testMalformedReturnDataDoesNotRevertRelease() public {
        uint256 id = _createTok(payee, _time(block.timestamp));
        tok.setMode(1);
        agr.release(id);
        assertEq(tok.balanceOf(payee), 100 ether);         // paid, not credited
        assertEq(agr.owed(address(tok), payee), 0);
    }

    /// #936: a token that says "true" without moving anything is credited, never counted as paid.
    function testLyingTokenIsCreditedNotPaid() public {
        uint256 id = _createTok(payee, _time(block.timestamp));
        tok.setMode(2);
        agr.release(id);
        assertEq(uint8(agr.agreement(id).status), uint8(BullAgreement.Status.Released));
        assertEq(tok.balanceOf(payee), 0);
        assertEq(agr.owed(address(tok), payee), 100 ether);
        vm.prank(payee);
        vm.expectRevert(BullAgreement.TransferFailed.selector);
        agr.claim(address(tok));
        assertEq(agr.owed(address(tok), payee), 100 ether);
    }

    function testEthPayeeThatRejectsIsCreditedAndClaimsToAnotherWallet() public {
        V5Rejecter rej = new V5Rejecter();
        uint256 id = _createEth(address(rej), _time(block.timestamp));
        agr.release(id);
        assertEq(agr.owed(address(0), address(rej)), 1 ether);
        bool ok = rej.call_(address(agr), abi.encodeWithSelector(agr.claimTo.selector, address(0), other));
        assertTrue(ok);
        assertEq(other.balance, 1 ether);
        assertEq(agr.owed(address(0), address(rej)), 0);
    }

    function testEthClaimStillRejectingKeepsCredit() public {
        V5Rejecter rej = new V5Rejecter();
        uint256 id = _createEth(address(rej), _time(block.timestamp));
        agr.release(id);
        bool ok = rej.call_(address(agr), abi.encodeWithSelector(agr.claim.selector, address(0)));
        assertFalse(ok);
        assertEq(agr.owed(address(0), address(rej)), 1 ether);
    }

    // ---- held conditions (kinds 7/8): full happy path, continuity ----

    function _held(V5Feed f, BullAgreement.Kind k, uint256 v) internal returns (uint256 id) {
        BullAgreement.Condition[] memory cs = new BullAgreement.Condition[](1);
        cs[0] = BullAgreement.Condition(k, address(f), abi.encodeWithSignature("px()"), v);
        id = _createEth(payee, cs);
    }

    /// Reports #1265, #1267, #1269, #1276, #1301, #1334: release() must work after a continuous hold with regular pokes.
    function testHeldGteReleasesAfterContinuousHoldWithRegularPokes() public {
        V5Feed f = new V5Feed();
        f.set(100);
        uint256 id = _held(f, BullAgreement.Kind.CallGteHeld, 100);
        agr.poke(id, 0);
        uint64 t0 = agr.since(id, 0);
        for (uint256 i = 0; i < 3; i++) { vm.warp(block.timestamp + 200); agr.poke(id, 0); }
        assertEq(block.timestamp, uint256(t0) + 600);
        assertEq(agr.since(id, 0), t0);                    // one unbroken run
        agr.release(id);                                   // now >= since + 600 and the last poke is fresh
        assertEq(payee.balance, 1 ether);
    }

    function testHeldLteReleasesAfterContinuousHold() public {
        V5Feed f = new V5Feed();
        f.set(10);
        uint256 id = _held(f, BullAgreement.Kind.CallLteHeld, 10);
        agr.poke(id, 0);
        vm.warp(block.timestamp + 290); agr.poke(id, 0);
        vm.warp(block.timestamp + 290); agr.poke(id, 0);
        vm.warp(block.timestamp + 20);  agr.poke(id, 0);
        agr.release(id);
        assertEq(payee.balance, 1 ether);
    }

    function testHeldReleaseWorksUpToMaxGapAfterTheLastPoke() public {
        V5Feed f = new V5Feed();
        f.set(100);
        uint256 id = _held(f, BullAgreement.Kind.CallGteHeld, 100);
        agr.poke(id, 0);
        vm.warp(block.timestamp + 290); agr.poke(id, 0);
        vm.warp(block.timestamp + 290); agr.poke(id, 0);
        vm.warp(block.timestamp + 290);                    // 870s since the start, the last poke is 290s old (inside MAX_GAP)
        agr.release(id);
        assertEq(payee.balance, 1 ether);
    }

    function testHeldReleaseRevertsWhenLastPokeIsStale() public {
        V5Feed f = new V5Feed();
        f.set(100);
        uint256 id = _held(f, BullAgreement.Kind.CallGteHeld, 100);
        agr.poke(id, 0);
        vm.warp(block.timestamp + 290); agr.poke(id, 0);
        vm.warp(block.timestamp + 290); agr.poke(id, 0);
        vm.warp(block.timestamp + 301);                    // last poke older than MAX_GAP
        vm.expectRevert(BullAgreement.NotMet.selector);
        agr.release(id);
    }

    /// A false reading ends the run, is recorded, and a later true reading starts a new hold from zero.
    function testFalseReadingResetsAndIsRecorded() public {
        V5Feed f = new V5Feed();
        f.set(100);
        uint256 id = _held(f, BullAgreement.Kind.CallGteHeld, 100);
        agr.poke(id, 0);
        vm.warp(block.timestamp + 250); agr.poke(id, 0);
        f.set(50);
        vm.warp(block.timestamp + 10);
        agr.poke(id, 0);
        assertEq(agr.since(id, 0), 0);
        assertEq(agr.lastSeen(id, 0), 0);
        assertEq(agr.lastFalse(id, 0), uint64(block.timestamp));
        f.set(100);
        uint64 restart = uint64(block.timestamp + 1);
        vm.warp(restart); agr.poke(id, 0);
        assertEq(agr.since(id, 0), restart);
        vm.warp(block.timestamp + 590);
        vm.expectRevert(BullAgreement.NotMet.selector);
        agr.release(id);                                   // only 590s since the restart
    }

    /// Release also re-reads the value: a feed that dropped after the last poke blocks it.
    function testHeldReleaseRechecksTheValueNow() public {
        V5Feed f = new V5Feed();
        f.set(100);
        uint256 id = _held(f, BullAgreement.Kind.CallGteHeld, 100);
        agr.poke(id, 0);
        vm.warp(block.timestamp + 200); agr.poke(id, 0);
        vm.warp(block.timestamp + 200); agr.poke(id, 0);
        vm.warp(block.timestamp + 200); agr.poke(id, 0);
        f.set(1);
        vm.expectRevert(BullAgreement.NotMet.selector);
        agr.release(id);
    }
}
