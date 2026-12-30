// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../TimEvaluatorRegistry.sol";
import "../TimMockBond.sol";
import "../MerkleClaim.sol";
import "../TimAnchorRegistry.sol";

/// Second security review (inverted reproductions S1-S4, C1, C2, A1) plus the new rules.
contract Fix2EvalTest is Test {
    TimMockBond tok;
    TimEvaluatorRegistry reg;
    address owner = address(0xA0);
    address sink = address(0xDEAD);
    uint256 pk = 0xE1;
    address ev;
    bytes32 constant CHAIN = keccak256("base");
    bytes32 constant SET = bytes32(uint256(uint160(0xC0FFEE)));
    bytes32 constant TERMS = keccak256("terms");
    bytes32 R1;
    uint256 constant BOND = 1000 ether;

    function setUp() public {
        vm.warp(1_800_000_000);
        tok = new TimMockBond();
        reg = new TimEvaluatorRegistry(owner, address(tok), sink, 7 days, 5000, 100 ether);
        R1 = reg.R1();
        ev = vm.addr(pk);
        tok.mint(ev, BOND);
        vm.startPrank(ev);
        tok.approve(address(reg), BOND);
        reg.register(BOND, 3, 5_000_000_000, keccak256("profile"));
        vm.stopPrank();
    }

    function _dec(uint256 dealId, uint8 outcome, bytes32 rule, bytes32 terms, bytes32 evid, bytes32 exp, uint64 obs, uint64 lim) internal view returns (TimEvaluatorRegistry.Decision memory) {
        return TimEvaluatorRegistry.Decision({ chainKey: CHAIN, settlement: SET, dealId: dealId, termsHash: terms, ruleId: rule, outcome: outcome, evidenceHash: evid, expectedHash: exp, observedAt: obs, limit: lim, signedAt: uint64(block.timestamp) });
    }

    function _sig(TimEvaluatorRegistry r, TimEvaluatorRegistry.Decision memory d) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(pk, r.decisionDigest(d));
        return abi.encodePacked(rr, s, v);
    }

    // S1 inverted: a bogus decision cannot be recorded after an acceptance, cannot dodge the deadline and cannot block the real decision.
    function test_S1_bogus_decision_is_not_an_answer_and_does_not_block_the_real_one() public {
        vm.prank(ev);
        reg.accept(TimEvaluatorRegistry.Acceptance(CHAIN, SET, 1, TERMS, R1, uint64(block.timestamp + 1 hours)), "");
        TimEvaluatorRegistry.Decision memory junkRule = _dec(1, 1, keccak256("junk"), TERMS, 0, 0, 0, 0);
        bytes memory sj = _sig(reg, junkRule);
        vm.expectRevert(bytes("not the accepted decision"));
        reg.recordDecision(junkRule, sj);
        TimEvaluatorRegistry.Decision memory wrongTerms = _dec(1, 0, reg.R1(), bytes32(uint256(0xdead)), keccak256("h"), keccak256("h"), 0, 0);
        bytes memory sw = _sig(reg, wrongTerms);
        vm.expectRevert(bytes("not the accepted decision"));
        reg.recordDecision(wrongTerms, sw);
        // the real decision can still be recorded
        TimEvaluatorRegistry.Decision memory real = _dec(1, 0, reg.R1(), TERMS, keccak256("h"), keccak256("h"), 0, 0);
        reg.recordDecision(real, _sig(reg, real));
        vm.warp(block.timestamp + 2 hours);
        vm.expectRevert(bytes("answered in time"));
        reg.slashMissedDeadline(ev, CHAIN, SET, 1);
    }

    function test_S1_missed_deadline_is_slashed_when_only_bogus_decisions_exist() public {
        vm.prank(ev);
        reg.accept(TimEvaluatorRegistry.Acceptance(CHAIN, SET, 2, TERMS, R1, uint64(block.timestamp + 1 hours)), "");
        TimEvaluatorRegistry.Decision memory bogus = _dec(2, 1, keccak256("junk"), bytes32(uint256(0xdead)), 0, 0, 0, 0);
        bytes memory sb = _sig(reg, bogus);
        vm.expectRevert(bytes("not the accepted decision"));
        reg.recordDecision(bogus, sb);
        vm.warp(block.timestamp + 2 hours);
        reg.slashMissedDeadline(ev, CHAIN, SET, 2);
        assertEq(tok.balanceOf(sink), BOND / 2);
    }

    function test_S1_cannot_accept_a_deal_that_is_already_recorded() public {
        TimEvaluatorRegistry.Decision memory d = _dec(3, 0, reg.R1(), TERMS, keccak256("h"), keccak256("h"), 0, 0);
        reg.recordDecision(d, _sig(reg, d));
        vm.prank(ev);
        vm.expectRevert(bytes("already recorded"));
        reg.accept(TimEvaluatorRegistry.Acceptance(CHAIN, SET, 3, TERMS, R1, uint64(block.timestamp + 1 hours)), "");
    }

    function test_S1_acceptance_binds_terms_and_rule_in_the_digest() public view {
        TimEvaluatorRegistry.Acceptance memory a = TimEvaluatorRegistry.Acceptance(CHAIN, SET, 3, TERMS, reg.R1(), 100);
        TimEvaluatorRegistry.Acceptance memory b = TimEvaluatorRegistry.Acceptance(CHAIN, SET, 3, TERMS, reg.R2(), 100);
        TimEvaluatorRegistry.Acceptance memory c = TimEvaluatorRegistry.Acceptance(CHAIN, SET, 3, bytes32(uint256(1)), reg.R1(), 100);
        assertTrue(reg.acceptanceDigest(a) != reg.acceptanceDigest(b));
        assertTrue(reg.acceptanceDigest(a) != reg.acceptanceDigest(c));
    }

    // S2 inverted: a dust bond is slashed by at least 1 wei.
    function test_S2_dust_bond_loses_at_least_one_wei() public {
        TimEvaluatorRegistry r2 = new TimEvaluatorRegistry(owner, address(tok), sink, 1 days, 100, 1); // 1 percent
        tok.mint(ev, 99);
        vm.startPrank(ev);
        tok.approve(address(r2), 99);
        r2.register(99, 1, 1, 0);
        vm.stopPrank();
        TimEvaluatorRegistry.Decision memory a = _dec(5, 0, reg.R1(), TERMS, keccak256("h"), keccak256("h"), 0, 0);
        TimEvaluatorRegistry.Decision memory b = _dec(5, 1, reg.R1(), TERMS, keccak256("h"), keccak256("h"), 0, 0);
        r2.slashDoubleSign(a, _sig(r2, a), b, _sig(r2, b));
        assertEq(uint256(r2.evaluatorOf(ev).bond), 98);
        assertEq(tok.balanceOf(sink), 1);
    }

    function test_S2_one_wei_bond_is_slashed_to_zero_and_a_zero_bond_reverts() public {
        TimEvaluatorRegistry r2 = new TimEvaluatorRegistry(owner, address(tok), sink, 1 days, 1, 1); // 0.01 percent
        tok.mint(ev, 1);
        vm.startPrank(ev);
        tok.approve(address(r2), 1);
        r2.register(1, 1, 1, 0);
        vm.stopPrank();
        TimEvaluatorRegistry.Decision memory d1 = _dec(1, 0, reg.R1(), TERMS, keccak256("x"), keccak256("h"), 0, 0); // R1 release, hash mismatch
        TimEvaluatorRegistry.Decision memory d2 = _dec(2, 0, reg.R1(), TERMS, keccak256("x"), keccak256("h"), 0, 0);
        r2.slashSelfContradiction(d1, _sig(r2, d1));
        assertEq(uint256(r2.evaluatorOf(ev).bond), 0);
        bytes memory s2 = _sig(r2, d2);
        vm.expectRevert(bytes("nothing to slash"));
        r2.slashSelfContradiction(d2, s2);
    }

    // S3 inverted: after a recorded decision the bond stays locked for PROOF_WINDOW, so a late DoubleSign proof still finds it.
    function test_S3_recorded_decision_locks_the_bond_for_the_proof_window() public {
        TimEvaluatorRegistry.Decision memory a = _dec(9, 0, reg.R1(), TERMS, keccak256("h"), keccak256("h"), 0, 0);
        TimEvaluatorRegistry.Decision memory b = _dec(9, 1, reg.R1(), TERMS, keccak256("h"), keccak256("h"), 0, 0);
        bytes memory sa = _sig(reg, a);
        bytes memory sb = _sig(reg, b);
        reg.recordDecision(a, sa);
        uint64 rec = uint64(block.timestamp);
        assertEq(reg.evaluatorOf(ev).lockedUntil, rec + reg.PROOF_WINDOW());
        vm.startPrank(ev);
        reg.requestWithdraw(BOND);
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectRevert(bytes("bond locked"));
        reg.executeWithdraw();
        vm.stopPrank();
        vm.warp(block.timestamp + 10 days);
        reg.slashDoubleSign(a, sa, b, sb); // the late proof still reaches the bond
        assertEq(tok.balanceOf(sink), BOND / 2);
        vm.warp(uint256(rec) + reg.PROOF_WINDOW() + 1);
        vm.prank(ev);
        reg.executeWithdraw();
        assertEq(tok.balanceOf(ev), BOND / 2);
    }

    // S4 inverted: consistent decisions under two different rules are not a DoubleSign; under the same rule and terms they are.
    function test_S4_two_rules_one_deal_is_not_a_double_sign() public {
        TimEvaluatorRegistry.Decision memory a = _dec(11, 0, reg.R1(), TERMS, keccak256("h"), keccak256("h"), 0, 0);
        TimEvaluatorRegistry.Decision memory b = _dec(11, 1, reg.R2(), TERMS, 0, 0, 0, uint64(block.timestamp + 100));
        assertFalse(reg.contradicts(a));
        assertFalse(reg.contradicts(b));
        bytes memory sa = _sig(reg, a);
        bytes memory sb = _sig(reg, b);
        vm.expectRevert(bytes("different rules"));
        reg.slashDoubleSign(a, sa, b, sb);
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND);
    }

    function test_S4_same_rule_same_terms_release_and_object_is_a_double_sign() public {
        TimEvaluatorRegistry.Decision memory a = _dec(12, 0, reg.R2(), TERMS, 0, 0, uint64(block.timestamp), uint64(block.timestamp + 100));
        TimEvaluatorRegistry.Decision memory b = _dec(12, 1, reg.R2(), TERMS, 0, 0, 0, uint64(block.timestamp + 100));
        reg.slashDoubleSign(a, _sig(reg, a), b, _sig(reg, b));
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND / 2);
    }
}

contract Fix2Tok {
    mapping(address => uint256) public balanceOf;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
}

contract Fix2ClaimTest is Test {
    Fix2Tok tok;
    MerkleClaim mc;
    address a1 = address(0xA1);
    address a2 = address(0xA2);
    uint256 m1 = 1000 ether;
    uint256 m2 = 500 ether;
    bytes32 root;
    uint64 t0 = 1_800_000_000;
    uint64 vs;
    uint64 dl;

    function setUp() public {
        vm.warp(t0);
        bytes32 l1 = keccak256(abi.encodePacked(a1, m1));
        bytes32 l2 = keccak256(abi.encodePacked(a2, m2));
        root = l1 <= l2 ? keccak256(abi.encodePacked(l1, l2)) : keccak256(abi.encodePacked(l2, l1));
        tok = new Fix2Tok();
        vs = t0 + 10 days;
        dl = vs + 365 days;
    }

    function _mk(uint64 vestStart) internal returns (MerkleClaim m) {
        m = new MerkleClaim(address(tok), root, dl, 0, 90 days, address(0xDEAD), m1 + m2, vestStart);
        tok.mint(address(m), m1 + m2);
    }

    function _p1() internal view returns (bytes32[] memory p) { p = new bytes32[](1); p[0] = keccak256(abi.encodePacked(a2, m2)); }

    // C1 inverted: no vestStart in the past, neither in the constructor nor later.
    function test_C1_vestStart_in_the_past_is_refused() public {
        mc = _mk(0);
        vm.expectRevert(bytes("vestStart"));
        mc.setVestStart(1);
        vm.expectRevert(bytes("vestStart"));
        mc.setVestStart(t0 - 1);
        vm.expectRevert(bytes("vestStart"));
        new MerkleClaim(address(tok), root, dl, 0, 90 days, address(0xDEAD), m1 + m2, t0 - 1);
        mc.setVestStart(t0); // now is fine
        assertEq(mc.vestStart(), t0);
    }

    // C2 inverted: vestStart must leave vestDuration + CLAIM_GRACE before the deadline: the owner cannot close the window and sweep.
    function test_C2_claim_window_cannot_be_shrunk() public {
        mc = _mk(0);
        vm.expectRevert(bytes("claim window"));
        mc.setVestStart(dl - 1);
        uint64 latest = dl - 90 days - mc.CLAIM_GRACE();
        vm.expectRevert(bytes("claim window"));
        mc.setVestStart(latest + 1);
        mc.setVestStart(latest);
        vm.warp(latest);
        mc.claim(a1, m1, _p1()); // claims are open for at least vestDuration + CLAIM_GRACE
        vm.warp(latest + 90 days + 30 days);
        mc.release(a1);
        assertEq(tok.balanceOf(a1), m1);
    }

    function test_constructor_validation() public {
        vm.expectRevert(bytes("vestDuration"));
        new MerkleClaim(address(tok), root, dl, 0, 0, address(0xDEAD), m1 + m2, vs);
        vm.expectRevert(bytes("bps"));
        new MerkleClaim(address(tok), root, dl, 10_001, 90 days, address(0xDEAD), m1 + m2, vs);
        vm.expectRevert(bytes("deadline")); // window shorter than vestDuration + grace even from now
        new MerkleClaim(address(tok), root, t0 + 119 days, 0, 90 days, address(0xDEAD), m1 + m2, 0);
        vm.expectRevert(bytes("claim window"));
        new MerkleClaim(address(tok), root, vs + 119 days, 0, 90 days, address(0xDEAD), m1 + m2, vs);
        new MerkleClaim(address(tok), root, vs + 120 days, 0, 90 days, address(0xDEAD), m1 + m2, vs); // exactly the minimum
        new MerkleClaim(address(tok), root, dl, 10_000, 90 days, address(0xDEAD), m1 + m2, vs); // bps bound is inclusive
    }
}

contract Fix2AnchorTest is Test {
    TimAnchorRegistry r;
    bytes32 uid;

    function setUp() public {
        r = new TimAnchorRegistry(address(this));
        uid = r.registerSchema("s");
        r.setAnchorer(address(this), true);
    }

    // A1 inverted: the epoch is gapless per (anchorer, schema).
    function test_A1_epoch_cannot_jump() public {
        vm.expectRevert(TimAnchorRegistry.EpochNotNext.selector);
        r.anchor(uid, type(uint64).max, bytes32(uint256(1)), 1, "");
        vm.expectRevert(TimAnchorRegistry.EpochNotNext.selector);
        r.anchor(uid, 0, bytes32(uint256(1)), 1, "");
        vm.expectRevert(TimAnchorRegistry.EpochNotNext.selector);
        r.anchor(uid, 2, bytes32(uint256(1)), 1, "");
        r.anchor(uid, 1, bytes32(uint256(1)), 1, "");
        vm.expectRevert(TimAnchorRegistry.EpochNotNext.selector);
        r.anchor(uid, 3, bytes32(uint256(2)), 1, "");
        r.anchor(uid, 2, bytes32(uint256(2)), 1, "");
        assertEq(uint256(r.lastEpoch(address(this), uid)), 2);
    }

    function test_A1_counters_are_per_anchorer_and_schema() public {
        bytes32 uid2 = r.registerSchema("s2");
        r.anchor(uid, 1, bytes32(uint256(1)), 1, "");
        r.anchor(uid2, 1, bytes32(uint256(1)), 1, "");
        r.setAnchorer(address(0xBEEF), true);
        vm.prank(address(0xBEEF));
        r.anchor(uid, 1, bytes32(uint256(3)), 1, "");
    }
}
