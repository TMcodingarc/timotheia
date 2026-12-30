// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../TimEvaluatorRegistry.sol";
import "../TimMockBond.sol";

/// USDT style token: transfer and transferFrom return nothing.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function approve(address sp, uint256 v) external { allowance[msg.sender][sp] = v; }
    function transfer(address to, uint256 v) external { balanceOf[msg.sender] -= v; balanceOf[to] += v; }
    function transferFrom(address f, address to, uint256 v) external { allowance[f][msg.sender] -= v; balanceOf[f] -= v; balanceOf[to] += v; }
}

/// Takes 1 percent of every transfer.
contract FeeToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function approve(address sp, uint256 v) external returns (bool) { allowance[msg.sender][sp] = v; return true; }
    function transfer(address to, uint256 v) external returns (bool) { balanceOf[msg.sender] -= v; balanceOf[to] += v - v / 100; return true; }
    function transferFrom(address f, address to, uint256 v) external returns (bool) { allowance[f][msg.sender] -= v; balanceOf[f] -= v; balanceOf[to] += v - v / 100; return true; }
}

contract TimEvaluatorRegistryTest is Test {
    TimMockBond tok;
    TimEvaluatorRegistry reg;
    address owner = address(0xA0);
    address sink = address(0xDEAD);
    address stranger = address(0xBAD);
    uint256 pk = 0xE1;
    address ev;
    uint256 pk2 = 0xE2;
    address ev2;
    bytes32 constant CHAIN = keccak256("base");
    bytes32 constant SET = bytes32(uint256(uint160(0xC0FFEE))); // the settlement contract of the test deals
    bytes32 constant SET2 = bytes32(uint256(uint160(0xBEEF02)));
    uint256 constant BOND = 1000 ether;
    uint256 constant MIN = 100 ether;

    function setUp() public {
        vm.warp(1_800_000_000);
        tok = new TimMockBond();
        reg = new TimEvaluatorRegistry(owner, address(tok), sink, 7 days, 5000, MIN);
        ev = vm.addr(pk);
        ev2 = vm.addr(pk2);
        _register(ev, BOND);
    }

    function _register(address who, uint256 amount) internal {
        tok.mint(who, amount);
        vm.startPrank(who);
        tok.approve(address(reg), amount);
        reg.register(amount, 3, 5_000_000_000, keccak256("profile"));
        vm.stopPrank();
    }

    function _d(uint256 dealId, uint8 outcome, bytes32 rule) internal view returns (TimEvaluatorRegistry.Decision memory d) {
        d = TimEvaluatorRegistry.Decision({
            chainKey: CHAIN, settlement: SET, dealId: dealId, termsHash: keccak256("terms"), ruleId: rule, outcome: outcome,
            evidenceHash: keccak256("h"), expectedHash: keccak256("h"), observedAt: uint64(block.timestamp - 100), limit: uint64(block.timestamp + 100), signedAt: uint64(block.timestamp)
        });
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _sigD(uint256 key, TimEvaluatorRegistry.Decision memory d) internal view returns (bytes memory) {
        return _sign(key, reg.decisionDigest(d));
    }

    // ------------------------------------------------------------ digest is the documented EIP-712 value (independent computation)
    function test_digest_matches_independent_eip712() public view {
        TimEvaluatorRegistry.Decision memory d = _d(7, 0, reg.R1());
        bytes32 th = keccak256("Decision(bytes32 chainKey,bytes32 settlement,uint256 dealId,bytes32 termsHash,bytes32 ruleId,uint8 outcome,bytes32 evidenceHash,bytes32 expectedHash,uint64 observedAt,uint64 limit,uint64 signedAt)");
        bytes32 sh = keccak256(abi.encode(th, d.chainKey, d.settlement, d.dealId, d.termsHash, d.ruleId, d.outcome, d.evidenceHash, d.expectedHash, d.observedAt, d.limit, d.signedAt));
        bytes32 dom = keccak256(abi.encode(keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"), keccak256("TimEvaluatorRegistry"), keccak256("1"), block.chainid, address(reg)));
        assertEq(reg.decisionDigest(d), keccak256(abi.encodePacked("\x19\x01", dom, sh)));
        TimEvaluatorRegistry.Acceptance memory a = TimEvaluatorRegistry.Acceptance(CHAIN, SET, 7, keccak256("terms"), reg.R1(), 1234);
        bytes32 ah = keccak256(abi.encode(keccak256("Acceptance(bytes32 chainKey,bytes32 settlement,uint256 dealId,bytes32 termsHash,bytes32 ruleId,uint64 respondBy)"), CHAIN, SET, uint256(7), keccak256("terms"), reg.R1(), uint64(1234)));
        assertEq(reg.acceptanceDigest(a), keccak256(abi.encodePacked("\x19\x01", dom, ah)));
    }

    // ------------------------------------------------------------ register, bond, withdraw
    function test_register_takes_the_bond_and_sets_state() public view {
        TimEvaluatorRegistry.Evaluator memory e = reg.evaluatorOf(ev);
        assertTrue(e.registered);
        assertEq(uint256(e.bond), BOND);
        assertEq(tok.balanceOf(address(reg)), BOND);
        assertTrue(reg.isActive(ev));
    }

    function test_register_rules() public {
        tok.mint(ev2, 1000 ether);
        vm.startPrank(ev2);
        tok.approve(address(reg), 1000 ether);
        vm.expectRevert("bond too small");
        reg.register(MIN - 1, 1, 1, 0);
        vm.expectRevert("no types");
        reg.register(MIN, 0, 1, 0);
        reg.register(MIN, 1, 1, 0);
        vm.expectRevert("registered");
        reg.register(MIN, 1, 1, 0);
        vm.stopPrank();
    }

    function test_withdraw_needs_the_delay_and_only_the_owner_of_the_bond() public {
        vm.prank(stranger);
        vm.expectRevert("not registered");
        reg.requestWithdraw(1);
        vm.startPrank(ev);
        vm.expectRevert("amount");
        reg.requestWithdraw(BOND + 1);
        reg.requestWithdraw(400 ether);
        vm.expectRevert("request open");
        reg.requestWithdraw(1);
        vm.expectRevert("delay not over");
        reg.executeWithdraw();
        vm.warp(block.timestamp + 7 days - 1);
        vm.expectRevert("delay not over");
        reg.executeWithdraw();
        vm.warp(block.timestamp + 1);
        reg.executeWithdraw();
        vm.stopPrank();
        assertEq(tok.balanceOf(ev), 400 ether);
        assertEq(uint256(reg.evaluatorOf(ev).bond), 600 ether);
        vm.prank(ev);
        vm.expectRevert("no request");
        reg.executeWithdraw();
    }

    function test_open_withdrawal_that_drops_below_minimum_makes_it_inactive_and_cancel_restores() public {
        vm.startPrank(ev);
        reg.requestWithdraw(BOND - MIN + 1);
        assertFalse(reg.isActive(ev));
        reg.cancelWithdraw();
        assertTrue(reg.isActive(ev));
        vm.expectRevert("no request");
        reg.cancelWithdraw();
        vm.stopPrank();
    }

    function test_bond_stays_slashable_during_the_withdrawal_delay_and_withdraw_clamps() public {
        vm.prank(ev);
        reg.requestWithdraw(BOND);
        TimEvaluatorRegistry.Decision memory a = _d(1, 0, reg.R3());
        TimEvaluatorRegistry.Decision memory b = _d(1, 1, reg.R3());
        reg.slashDoubleSign(a, _sigD(pk, a), b, _sigD(pk, b));
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND / 2);
        vm.warp(block.timestamp + 7 days);
        vm.prank(ev);
        reg.executeWithdraw();
        assertEq(tok.balanceOf(ev), BOND / 2); // got only what was left
        assertEq(uint256(reg.evaluatorOf(ev).bond), 0);
        assertEq(tok.balanceOf(sink), BOND / 2);
    }

    function test_add_bond_and_profile() public {
        tok.mint(ev, 50 ether);
        vm.startPrank(ev);
        tok.approve(address(reg), 50 ether);
        reg.addBond(50 ether);
        reg.setProfile(7, 1, keccak256("p2"));
        vm.stopPrank();
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND + 50 ether);
        assertEq(reg.evaluatorOf(ev).typesMask, 7);
        vm.prank(stranger);
        vm.expectRevert("not registered");
        reg.addBond(1);
        vm.prank(stranger);
        vm.expectRevert("not registered");
        reg.setProfile(1, 1, 0);
    }

    // ------------------------------------------------------------ record decisions
    function test_record_decision_stores_time_once_and_wrong_signer_is_refused() public {
        TimEvaluatorRegistry.Decision memory d = _d(5, 0, reg.R1());
        reg.recordDecision(d, _sigD(pk, d));
        assertEq(reg.recordedAt(ev, reg.dealKeyOf(CHAIN, SET, 5)), uint64(block.timestamp));
        bytes memory sg1 = _sigD(pk, d);
        vm.expectRevert("already recorded");
        reg.recordDecision(d, sg1);
        // signed by a key that is not a registered evaluator
        TimEvaluatorRegistry.Decision memory d2 = _d(6, 0, reg.R1());
        bytes memory sg2 = _sigD(pk2, d2);
        vm.expectRevert("not an evaluator");
        reg.recordDecision(d2, sg2);
        // a signature over different fields recovers to another address, which is not registered
        TimEvaluatorRegistry.Decision memory d3 = _d(8, 0, reg.R1());
        bytes memory sig = _sigD(pk, d3);
        d3.dealId = 9;
        vm.expectRevert("not an evaluator");
        reg.recordDecision(d3, sig);
    }

    function test_record_rejects_bad_signature_shapes_future_and_bad_outcome() public {
        TimEvaluatorRegistry.Decision memory d = _d(5, 0, reg.R1());
        vm.expectRevert("bad signature");
        reg.recordDecision(d, hex"1234");
        bytes memory sig = _sigD(pk, d);
        sig[64] = bytes1(uint8(29));
        vm.expectRevert("bad signature");
        reg.recordDecision(d, sig);
        // high-s (malleable) signature
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, reg.decisionDigest(d));
        bytes32 hs = bytes32(0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141 - uint256(s));
        vm.expectRevert("bad signature");
        reg.recordDecision(d, abi.encodePacked(r, hs, v == 27 ? uint8(28) : uint8(27)));
        TimEvaluatorRegistry.Decision memory f = _d(5, 0, reg.R1());
        f.signedAt = uint64(block.timestamp + 11 minutes);
        bytes memory sg3 = _sigD(pk, f);
        vm.expectRevert("signed in the future");
        reg.recordDecision(f, sg3);
        TimEvaluatorRegistry.Decision memory o = _d(5, 3, reg.R1());
        bytes memory sg4 = _sigD(pk, o);
        vm.expectRevert("outcome");
        reg.recordDecision(o, sg4);
    }

    // ------------------------------------------------------------ slash: double sign
    function test_double_sign_slashes_once_and_the_sink_gets_it_nobody_else() public {
        TimEvaluatorRegistry.Decision memory a = _d(1, 0, reg.R3());
        TimEvaluatorRegistry.Decision memory b = _d(1, 1, reg.R3());
        uint256 before = tok.balanceOf(stranger);
        bytes memory sa = _sigD(pk, a);
        bytes memory sb = _sigD(pk, b);
        vm.prank(stranger);
        reg.slashDoubleSign(a, sa, b, sb);
        assertEq(tok.balanceOf(stranger), before); // the reporter gets nothing
        assertEq(tok.balanceOf(sink), BOND / 2);
        assertEq(reg.evaluatorOf(ev).slashCount, 1);
        bytes memory sg5 = _sigD(pk, a);
        bytes memory sg6 = _sigD(pk, b);
        vm.expectRevert("already slashed");
        reg.slashDoubleSign(a, sg5, b, sg6);
        bytes memory sg7 = _sigD(pk, b);
        bytes memory sg8 = _sigD(pk, a);
        vm.expectRevert("already slashed");
        reg.slashDoubleSign(b, sg7, a, sg8);
    }

    function _expectDouble(string memory err, uint256 k1, TimEvaluatorRegistry.Decision memory a, uint256 k2, TimEvaluatorRegistry.Decision memory b) internal {
        bytes memory s1 = _sigD(k1, a);
        bytes memory s2 = _sigD(k2, b);
        vm.expectRevert(bytes(err));
        reg.slashDoubleSign(a, s1, b, s2);
    }

    function test_double_sign_needs_a_real_conflict_same_signer_same_deal() public {
        TimEvaluatorRegistry.Decision memory a = _d(1, 0, reg.R3());
        TimEvaluatorRegistry.Decision memory same = _d(1, 0, reg.R3());
        same.evidenceHash = keccak256("other evidence");
        _expectDouble("no conflict", pk, a, pk, same); // same outcome, different evidence: not a fault
        _expectDouble("no conflict", pk, a, pk, _d(1, 2, reg.R3())); // refuse then release is a legitimate update
        _expectDouble("different deals", pk, a, pk, _d(2, 1, reg.R3()));
        _expectDouble("different signers", pk, a, pk2, _d(1, 1, reg.R3()));
        TimEvaluatorRegistry.Decision memory c = _d(1, 1, reg.R3());
        c.chainKey = keccak256("robinhood");
        _expectDouble("different deals", pk, a, pk, c);
        TimEvaluatorRegistry.Decision memory c2 = _d(1, 1, reg.R3());
        c2.settlement = SET2;
        _expectDouble("different deals", pk, a, pk, c2);
    }

    function test_slash_of_a_signer_that_is_not_an_evaluator_fails() public {
        TimEvaluatorRegistry.Decision memory a = _d(1, 0, reg.R3());
        TimEvaluatorRegistry.Decision memory b = _d(1, 1, reg.R3());
        bytes memory sg19 = _sigD(pk2, a);
        bytes memory sg20 = _sigD(pk2, b);
        vm.expectRevert("not an evaluator");
        reg.slashDoubleSign(a, sg19, b, sg20);
    }

    // ------------------------------------------------------------ accept and slash: missed deadline
    function _accept(uint256 dealId, uint64 respondBy) internal returns (TimEvaluatorRegistry.Acceptance memory a) {
        a = TimEvaluatorRegistry.Acceptance(CHAIN, SET, dealId, keccak256("terms"), reg.R1(), respondBy);
        vm.prank(ev);
        reg.accept(a, "");
    }

    function test_missed_deadline_when_nothing_was_recorded() public {
        _accept(9, uint64(block.timestamp + 1 hours));
        vm.expectRevert("not due yet");
        reg.slashMissedDeadline(ev, CHAIN, SET, 9);
        vm.warp(block.timestamp + 1 hours);
        vm.expectRevert("not due yet"); // exactly at respondBy is still in time
        reg.slashMissedDeadline(ev, CHAIN, SET, 9);
        vm.warp(block.timestamp + 1);
        reg.slashMissedDeadline(ev, CHAIN, SET, 9);
        assertEq(tok.balanceOf(sink), BOND / 2);
        vm.expectRevert("already slashed");
        reg.slashMissedDeadline(ev, CHAIN, SET, 9);
    }

    function test_missed_deadline_needs_an_on_chain_acceptance() public {
        vm.warp(block.timestamp + 10 days);
        vm.expectRevert("not accepted");
        reg.slashMissedDeadline(ev, CHAIN, SET, 9);
    }

    function test_answering_in_time_cannot_be_slashed_but_late_recording_can() public {
        uint64 by = uint64(block.timestamp + 1 hours);
        _accept(9, by);
        TimEvaluatorRegistry.Decision memory d = _d(9, 0, reg.R1());
        reg.recordDecision(d, _sigD(pk, d)); // recorded in time
        vm.warp(by + 10);
        vm.expectRevert("answered in time");
        reg.slashMissedDeadline(ev, CHAIN, SET, 9);

        _accept(10, by + 100);
        vm.warp(by + 200);
        TimEvaluatorRegistry.Decision memory late = _d(10, 0, reg.R1());
        reg.recordDecision(late, _sigD(pk, late)); // recorded after respondBy
        reg.slashMissedDeadline(ev, CHAIN, SET, 10);
        assertEq(reg.evaluatorOf(ev).slashCount, 1);
    }

    function test_accept_can_be_submitted_by_anyone_with_the_evaluators_signature() public {
        TimEvaluatorRegistry.Acceptance memory a = TimEvaluatorRegistry.Acceptance(CHAIN, SET, 11, keccak256("terms"), reg.R1(), uint64(block.timestamp + 2 hours));
        bytes memory sig = _sign(pk, reg.acceptanceDigest(a));
        vm.prank(stranger);
        reg.accept(a, sig);
        assertEq(reg.acceptedBy(ev, reg.dealKeyOf(CHAIN, SET, 11)), a.respondBy);
        vm.expectRevert("already accepted");
        reg.accept(a, sig);
        bytes memory sg2 = _sign(pk2, reg.acceptanceDigest(a)); // not a registered evaluator
        vm.expectRevert("not active");
        reg.accept(a, sg2);
    }

    function test_accept_bounds_respondBy_and_needs_an_active_bond() public {
        TimEvaluatorRegistry.Acceptance memory a = TimEvaluatorRegistry.Acceptance(CHAIN, SET, 12, keccak256("terms"), reg.R1(), uint64(block.timestamp));
        vm.prank(ev);
        vm.expectRevert("respondBy");
        reg.accept(a, "");
        a.respondBy = uint64(block.timestamp + 91 days);
        vm.prank(ev);
        vm.expectRevert("respondBy");
        reg.accept(a, "");
        a.respondBy = uint64(block.timestamp + 90 days);
        vm.prank(ev);
        reg.accept(a, "");
        vm.prank(stranger);
        vm.expectRevert("not active");
        reg.accept(a, "");
    }

    // review E-1 (inverted): the bond cannot leave while an acceptance is open, so the missed deadline stays slashable.
    function test_E1_withdraw_is_blocked_until_respondBy_plus_grace_and_missed_deadline_is_slashed() public {
        uint64 respondBy = uint64(block.timestamp + 30 days);
        _accept(9, respondBy);
        vm.prank(ev);
        reg.requestWithdraw(BOND);
        vm.warp(block.timestamp + 7 days);
        vm.prank(ev);
        vm.expectRevert("bond locked");
        reg.executeWithdraw();
        vm.warp(uint256(respondBy));
        vm.prank(ev);
        vm.expectRevert("bond locked");
        reg.executeWithdraw();
        vm.warp(uint256(respondBy) + 1);
        reg.slashMissedDeadline(ev, CHAIN, SET, 9); // slashable before the bond can leave
        assertEq(tok.balanceOf(sink), BOND / 2);
        vm.warp(uint256(respondBy) + 1 days + 1);
        vm.prank(ev);
        reg.executeWithdraw();
        assertEq(tok.balanceOf(ev), BOND / 2);
    }

    function test_E1_the_latest_acceptance_extends_the_lock_and_an_answered_one_still_locks_until_its_end() public {
        _accept(1, uint64(block.timestamp + 2 days));
        _accept(2, uint64(block.timestamp + 20 days));
        _accept(3, uint64(block.timestamp + 5 days));
        assertEq(reg.evaluatorOf(ev).lockedUntil, uint64(block.timestamp + 20 days + 1 days));
        vm.prank(ev);
        reg.requestWithdraw(1 ether);
        vm.warp(block.timestamp + 21 days);
        vm.prank(ev);
        vm.expectRevert("bond locked");
        reg.executeWithdraw();
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(ev);
        reg.executeWithdraw();
    }

    // ------------------------------------------------------------ review findings (inverted reproductions)
    // E-2: isActive never reverts after a slash lowers the bond below an open withdrawal request.
    function test_E2_isActive_is_false_not_a_revert_after_slash_with_open_withdrawal() public {
        vm.prank(ev);
        reg.requestWithdraw(BOND);
        TimEvaluatorRegistry.Decision memory d = _d(1, 1, reg.R1());
        reg.slashSelfContradiction(d, _sigD(pk, d));
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND / 2);
        assertFalse(reg.isActive(ev));
    }

    // E-3: there is no anchor hook any more, so nothing can brick recordDecision and a decision is recorded with only its own checks.
    function test_E3_record_decision_calls_no_other_contract() public {
        TimEvaluatorRegistry.Decision memory d = _d(2, 0, reg.R1());
        reg.recordDecision(d, _sigD(pk, d));
        assertEq(reg.recordedAt(ev, reg.dealKeyOf(CHAIN, SET, 2)), uint64(block.timestamp));
    }

    // E-4: the same chainKey and deal id on two settlement contracts are two deals: no slash across them, DoubleSign needs the same terms.
    function test_E4_two_contracts_with_one_deal_id_are_two_deals() public {
        TimEvaluatorRegistry.Decision memory d1 = _d(5, 0, keccak256("other"));
        TimEvaluatorRegistry.Decision memory d2 = _d(5, 1, keccak256("other"));
        d2.settlement = SET2;
        d2.termsHash = keccak256("termsOfContractY");
        _expectDouble("different deals", pk, d1, pk, d2);
        reg.recordDecision(d1, _sigD(pk, d1));
        reg.recordDecision(d2, _sigD(pk, d2)); // separate slot on the other contract
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND);
    }

    function test_E4_double_sign_needs_equal_terms_hash() public {
        TimEvaluatorRegistry.Decision memory d1 = _d(5, 0, keccak256("other"));
        TimEvaluatorRegistry.Decision memory d2 = _d(5, 1, keccak256("other"));
        d2.termsHash = keccak256("otherTerms");
        _expectDouble("different terms", pk, d1, pk, d2);
        d2.termsHash = d1.termsHash;
        reg.slashDoubleSign(d1, _sigD(pk, d1), d2, _sigD(pk, d2));
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND / 2);
    }

    // E-5: a Refuse is never recorded, so it cannot use up the slot of the final decision.
    function test_E5_refuse_is_not_recorded_and_the_final_decision_still_can_be() public {
        TimEvaluatorRegistry.Decision memory dr = _d(4, 2, reg.R1());
        bytes memory sr = _sigD(pk, dr);
        vm.expectRevert("refuse not recorded");
        reg.recordDecision(dr, sr);
        TimEvaluatorRegistry.Decision memory dd = _d(4, 0, reg.R1());
        reg.recordDecision(dd, _sigD(pk, dd));
        assertEq(reg.recordedAt(ev, reg.dealKeyOf(CHAIN, SET, 4)), uint64(block.timestamp));
    }

    // E-6: one incident is slashed once: a bad object after a release is DoubleSign or SelfContradiction, not both.
    function test_E6_one_incident_is_slashed_once() public {
        TimEvaluatorRegistry.Decision memory d1 = _d(6, 0, reg.R1());
        TimEvaluatorRegistry.Decision memory d2 = _d(6, 1, reg.R1());
        bytes memory s1 = _sigD(pk, d1);
        bytes memory s2 = _sigD(pk, d2);
        reg.slashDoubleSign(d1, s1, d2, s2);
        vm.expectRevert("already slashed");
        reg.slashSelfContradiction(d2, s2);
        assertEq(reg.evaluatorOf(ev).bond, BOND / 2);
        assertEq(reg.evaluatorOf(ev).slashCount, 1);
    }

    // E-7: a signer clock a few minutes ahead of block time is tolerated, far ahead is not.
    function test_E7_signedAt_tolerates_clock_skew() public {
        TimEvaluatorRegistry.Decision memory d = _d(7, 0, reg.R1());
        d.signedAt = uint64(block.timestamp + 5 minutes);
        reg.recordDecision(d, _sigD(pk, d));
        TimEvaluatorRegistry.Decision memory far = _d(8, 0, reg.R1());
        far.signedAt = uint64(block.timestamp + 10 minutes + 1);
        bytes memory sf = _sigD(pk, far);
        vm.expectRevert("signed in the future");
        reg.recordDecision(far, sf);
    }

    // E-8: tokens without return values work, fee-on-transfer tokens are refused.
    function test_E8_no_return_token_works_and_fee_token_is_refused() public {
        NoReturnToken nt = new NoReturnToken();
        TimEvaluatorRegistry r2 = new TimEvaluatorRegistry(owner, address(nt), sink, 7 days, 5000, MIN);
        nt.mint(ev2, BOND);
        vm.startPrank(ev2);
        nt.approve(address(r2), BOND);
        r2.register(BOND, 1, 1, 0);
        r2.requestWithdraw(BOND);
        vm.warp(block.timestamp + 7 days);
        r2.executeWithdraw();
        vm.stopPrank();
        assertEq(nt.balanceOf(ev2), BOND);

        FeeToken ft = new FeeToken();
        TimEvaluatorRegistry r3 = new TimEvaluatorRegistry(owner, address(ft), sink, 7 days, 5000, MIN);
        ft.mint(ev2, BOND);
        vm.startPrank(ev2);
        ft.approve(address(r3), BOND);
        vm.expectRevert("fee on transfer");
        r3.register(BOND, 1, 1, 0);
        vm.stopPrank();
    }

    function test_min_bond_must_be_positive() public {
        vm.expectRevert("min bond");
        new TimEvaluatorRegistry(owner, address(tok), sink, 7 days, 5000, 0);
        vm.prank(owner);
        vm.expectRevert("min bond");
        reg.setBondParams(1, 1, 0);
    }

    // ------------------------------------------------------------ slash: self contradiction
    function test_r1_release_with_a_different_hash_is_slashable() public {
        TimEvaluatorRegistry.Decision memory d = _d(3, 0, reg.R1());
        d.evidenceHash = keccak256("wrong bytes");
        reg.slashSelfContradiction(d, _sigD(pk, d));
        assertEq(tok.balanceOf(sink), BOND / 2);
        bytes memory sg22 = _sigD(pk, d);
        vm.expectRevert("already slashed");
        reg.slashSelfContradiction(d, sg22);
    }

    function _expectConsistent(TimEvaluatorRegistry.Decision memory d) internal {
        bytes memory sg = _sigD(pk, d);
        vm.expectRevert("consistent with its rule");
        reg.slashSelfContradiction(d, sg);
    }

    function test_consistent_decisions_are_never_slashable() public {
        _expectConsistent(_d(3, 0, reg.R1())); // hash matches
        _expectConsistent(_d(4, 0, reg.R2())); // seen in time
        TimEvaluatorRegistry.Decision memory late = _d(5, 1, reg.R2()); // object, seen late
        late.observedAt = late.limit + 1;
        _expectConsistent(late);
        TimEvaluatorRegistry.Decision memory never = _d(6, 1, reg.R2()); // object, never seen
        never.observedAt = 0;
        _expectConsistent(never);
        TimEvaluatorRegistry.Decision memory refuse = _d(7, 2, reg.R1());
        refuse.evidenceHash = keccak256("whatever");
        _expectConsistent(refuse);
        TimEvaluatorRegistry.Decision memory metric = _d(8, 0, reg.R3()); // R3 is not on-chain checkable: never slashed here
        metric.evidenceHash = keccak256("x");
        _expectConsistent(metric);
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND);
    }

    function test_r1_object_and_r2_contradictions() public {
        TimEvaluatorRegistry.Decision memory o = _d(1, 1, reg.R1());
        assertTrue(reg.contradicts(o)); // R1 never objects
        TimEvaluatorRegistry.Decision memory rLate = _d(2, 0, reg.R2());
        rLate.observedAt = rLate.limit + 1;
        assertTrue(reg.contradicts(rLate)); // released a late delivery
        TimEvaluatorRegistry.Decision memory rNever = _d(3, 0, reg.R2());
        rNever.observedAt = 0;
        assertTrue(reg.contradicts(rNever)); // released with no sighting
        TimEvaluatorRegistry.Decision memory oIn = _d(4, 1, reg.R2());
        assertTrue(reg.contradicts(oIn)); // objected although seen in time
    }

    function test_contradiction_signed_by_someone_else_slashes_the_signer_only() public {
        _register(ev2, BOND);
        TimEvaluatorRegistry.Decision memory d = _d(3, 0, reg.R1());
        d.evidenceHash = keccak256("wrong");
        reg.slashSelfContradiction(d, _sigD(pk2, d));
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND);
        assertEq(uint256(reg.evaluatorOf(ev2).bond), BOND / 2);
    }

    function test_repeated_slashes_on_different_deals_shrink_the_bond_and_deactivate() public {
        for (uint256 i = 1; i <= 4; i++) {
            TimEvaluatorRegistry.Decision memory d = _d(i, 0, reg.R1());
            d.evidenceHash = keccak256(abi.encode("wrong", i));
            reg.slashSelfContradiction(d, _sigD(pk, d));
        }
        assertEq(uint256(reg.evaluatorOf(ev).bond), BOND / 16);
        assertFalse(reg.isActive(ev)); // 62.5 ether < MIN
    }

    // ------------------------------------------------------------ access control and params
    function test_owner_only_params_and_owner_cannot_move_bonds() public {
        vm.prank(stranger);
        vm.expectRevert("not owner");
        reg.setBondParams(1, 1, 1);
        vm.prank(owner);
        reg.setBondParams(250_000_000, 3000, 7 ether);
        assertEq(reg.minBond(), 7 ether);
        assertEq(reg.bondFloorUsd6(), 250_000_000);
        assertEq(reg.bondHaircutBps(), 3000);
        vm.prank(owner);
        vm.expectRevert(bytes("bps"));
        reg.setBondParams(1, 10_001, 1);
        // the owner has no function that touches a bond: its own requestWithdraw fails because it is not registered
        vm.prank(owner);
        vm.expectRevert("not registered");
        reg.requestWithdraw(1);
        assertEq(tok.balanceOf(address(reg)), BOND);
    }

    function test_ownership_two_step() public {
        vm.prank(owner);
        reg.transferOwnership(stranger);
        vm.prank(address(0x77));
        vm.expectRevert("not pending owner");
        reg.acceptOwnership();
        vm.prank(stranger);
        reg.acceptOwnership();
        assertEq(reg.owner(), stranger);
    }

    function test_constructor_validation() public {
        vm.expectRevert("delay too short");
        new TimEvaluatorRegistry(owner, address(tok), sink, 1 hours, 5000, MIN);
        vm.expectRevert(bytes("bps"));
        new TimEvaluatorRegistry(owner, address(tok), sink, 7 days, 0, MIN);
        vm.expectRevert("zero address");
        new TimEvaluatorRegistry(owner, address(tok), address(0), 7 days, 5000, MIN);
    }
}
