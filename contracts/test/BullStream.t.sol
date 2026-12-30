// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../BullStream.sol";

contract SMockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blocked;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function block_(address a, bool b) external { blocked[a] = b; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) {
        require(!blocked[to], "blocked");
        balanceOf[msg.sender] -= a; balanceOf[to] += a; return true;
    }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract SRejecter {
    bool public accept;
    function set(bool a) external { accept = a; }
    receive() external payable { require(accept, "no"); }
    function pull(BullStream s, address asset) external { s.claim(asset); }
}

contract BullStreamTest is Test {
    BullStream st;
    SMockToken tok;
    address payer = address(0xA1);
    address payee = address(0xB2);
    address arbiter = address(0xC3);
    address treasury = address(0x7EA);
    uint256 signerPk = 0xA11CE;
    address signer = vm.addr(signerPk);

    function setUp() public {
        st = new BullStream(treasury, signer);
        tok = new SMockToken();
        vm.deal(payer, 10_000 ether);
        tok.mint(payer, 1_000_000e18);
        vm.prank(payer);
        tok.approve(address(st), type(uint256).max);
    }

    function _p(address to, address asset, uint256 amount, uint64 dur) internal pure returns (BullStream.Params memory p) {
        p.payee = to; p.asset = asset; p.amount = amount; p.durationSecs = dur;
    }

    function _quote(BullStream.Params memory p, address from, uint256 fee) internal view returns (BullStream.Quote memory q) {
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes32 h = keccak256(abi.encode(block.chainid, address(st), from, p.payee, p.arbiter, p.asset, p.amount, p.start, p.durationSecs, fee, exp));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)));
        q = BullStream.Quote(fee, exp, abi.encodePacked(r, s, v));
    }

    function _create(BullStream.Params memory p, uint256 fee) internal returns (uint256 id) {
        BullStream.Quote memory q = _quote(p, payer, fee);
        uint256 val = fee + (p.asset == address(0) ? p.amount : 0);
        vm.prank(payer);
        id = st.createStream{value: val}(p, q);
    }

    // ---- vesting math / withdraw ----

    function testLinearVestingEth() public {
        uint256 id = _create(_p(payee, address(0), 1000 ether, 1000), 0);
        assertEq(st.vested(id), 0);
        vm.warp(block.timestamp + 250);
        assertEq(st.vested(id), 250 ether);
        st.withdraw(id);
        assertEq(payee.balance, 250 ether);
        vm.warp(block.timestamp + 250);
        st.withdraw(id);
        assertEq(payee.balance, 500 ether);
        vm.warp(block.timestamp + 5000);
        st.withdraw(id);
        assertEq(payee.balance, 1000 ether);
        assertEq(uint8(st.stream(id).status), uint8(BullStream.Status.Done));
        vm.expectRevert(BullStream.NotOpen.selector);
        st.withdraw(id);
    }

    function testWithdrawNothingReverts() public {
        uint256 id = _create(_p(payee, address(0), 1 ether, 1000), 0);
        vm.expectRevert(BullStream.Nothing.selector);
        st.withdraw(id);
    }

    function testErc20Stream() public {
        uint256 id = _create(_p(payee, address(tok), 100e18, 100), 0);
        assertEq(tok.balanceOf(address(st)), 100e18);
        vm.warp(block.timestamp + 40);
        st.withdraw(id);
        assertEq(tok.balanceOf(payee), 40e18);
    }

    function testScheduledStartVestsNothingBeforeStart() public {
        BullStream.Params memory p = _p(payee, address(0), 100 ether, 100);
        p.start = uint64(block.timestamp + 1000);
        uint256 id = _create(p, 0);
        vm.warp(block.timestamp + 900);
        assertEq(st.vested(id), 0);
        vm.warp(block.timestamp + 150); // 50s into the stream
        assertEq(st.vested(id), 50 ether);
    }

    /// Rounding always favours the contract; the payee can never withdraw more than the deposit in total.
    function testNeverOverpaysWithOddAmounts() public {
        uint256 id = _create(_p(payee, address(0), 7, 3), 0);
        for (uint256 i = 0; i < 4; i++) {
            vm.warp(block.timestamp + 1);
            if (st.withdrawable(id) > 0) st.withdraw(id);
        }
        assertEq(payee.balance, 7);
        assertEq(address(st).balance, 0);
    }

    // ---- cancel ----

    function testCancelSplitsVestedAndUnvested() public {
        uint256 before = payer.balance;
        uint256 id = _create(_p(payee, address(0), 1000 ether, 1000), 0);
        vm.warp(block.timestamp + 300);
        vm.prank(payer);
        st.cancel(id);
        assertEq(payee.balance, 300 ether);
        assertEq(payer.balance, before - 300 ether);
        assertEq(address(st).balance, 0);
        vm.expectRevert(BullStream.NotOpen.selector);
        st.withdraw(id);
    }

    function testCancelAfterPartialWithdraw() public {
        uint256 id = _create(_p(payee, address(0), 1000 ether, 1000), 0);
        vm.warp(block.timestamp + 200);
        st.withdraw(id);
        vm.warp(block.timestamp + 300);
        vm.prank(payer);
        st.cancel(id);
        assertEq(payee.balance, 500 ether);
        assertEq(address(st).balance, 0);
    }

    function testOnlyPayerCancels() public {
        uint256 id = _create(_p(payee, address(0), 1 ether, 100), 0);
        vm.prank(payee);
        vm.expectRevert(BullStream.NotAllowed.selector);
        st.cancel(id);
    }

    function testCancelBeforeStartRefundsAll() public {
        BullStream.Params memory p = _p(payee, address(0), 5 ether, 100);
        p.start = uint64(block.timestamp + 1 days);
        uint256 before = payer.balance;
        uint256 id = _create(p, 0);
        vm.prank(payer);
        st.cancel(id);
        assertEq(payer.balance, before);
        assertEq(payee.balance, 0);
    }

    // ---- pause / resume ----

    function testPauseStopsClockAndResumeShiftsSchedule() public {
        BullStream.Params memory p = _p(payee, address(0), 1000 ether, 1000);
        p.arbiter = arbiter;
        uint256 id = _create(p, 0);
        vm.warp(block.timestamp + 400);
        vm.prank(arbiter);
        st.pause(id);
        vm.warp(block.timestamp + 5000);
        assertEq(st.vested(id), 400 ether);
        st.withdraw(id);
        assertEq(payee.balance, 400 ether);
        vm.prank(arbiter);
        st.resume(id);
        assertEq(st.vested(id), 400 ether);
        vm.warp(block.timestamp + 600);
        assertEq(st.vested(id), 1000 ether);
        vm.warp(block.timestamp + 1);
        assertEq(st.vested(id), 1000 ether);
    }

    function testPayerCanCancelWhilePaused() public {
        BullStream.Params memory p = _p(payee, address(0), 1000 ether, 1000);
        p.arbiter = arbiter;
        uint256 id = _create(p, 0);
        vm.warp(block.timestamp + 100);
        vm.prank(arbiter);
        st.pause(id);
        vm.warp(block.timestamp + 10_000);
        vm.prank(payer);
        st.cancel(id);
        assertEq(payee.balance, 100 ether);
        assertEq(address(st).balance, 0);
    }

    function testOnlyArbiterPauses() public {
        BullStream.Params memory p = _p(payee, address(0), 1 ether, 100);
        p.arbiter = arbiter;
        uint256 id = _create(p, 0);
        vm.prank(payer);
        vm.expectRevert(BullStream.NotAllowed.selector);
        st.pause(id);
        vm.prank(payee);
        vm.expectRevert(BullStream.NotAllowed.selector);
        st.pause(id);
    }

    function testNoArbiterNobodyPauses() public {
        uint256 id = _create(_p(payee, address(0), 1 ether, 100), 0);
        vm.prank(address(0));
        vm.expectRevert(BullStream.NotAllowed.selector);
        st.pause(id);
    }

    function testPauseBeforeStartDoesNotShiftOnEarlyResume() public {
        BullStream.Params memory p = _p(payee, address(0), 100 ether, 100);
        p.arbiter = arbiter;
        p.start = uint64(block.timestamp + 1000);
        uint256 id = _create(p, 0);
        vm.prank(arbiter);
        st.pause(id);
        vm.warp(block.timestamp + 500);
        vm.prank(arbiter);
        st.resume(id);
        assertEq(st.stream(id).start, p.start);
    }

    // ---- payee change / failure paths ----

    function testTransferPayee() public {
        uint256 id = _create(_p(payee, address(0), 100 ether, 100), 0);
        vm.prank(payee);
        st.transferPayee(id, address(0xD4));
        vm.warp(block.timestamp + 50);
        st.withdraw(id);
        assertEq(address(0xD4).balance, 50 ether);
        vm.prank(payee);
        vm.expectRevert(BullStream.NotAllowed.selector);
        st.transferPayee(id, address(0xE5));
    }

    /// A payee that rejects ETH must not lock the payer's refund.
    function testRejectingPayeeCannotBlockCancel() public {
        SRejecter bad = new SRejecter();
        uint256 before = payer.balance;
        uint256 id = _create(_p(address(bad), address(0), 100 ether, 100), 0);
        vm.warp(block.timestamp + 40);
        vm.prank(payer);
        st.cancel(id);
        assertEq(payer.balance, before - 40 ether);
        assertEq(st.owed(address(0), address(bad)), 40 ether);
        bad.set(true);
        bad.pull(st, address(0));
        assertEq(address(bad).balance, 40 ether);
        assertEq(address(st).balance, 0);
    }

    /// A token that blocks the payee must not lock the payer's refund.
    function testBlockedTokenPayeeCannotBlockCancel() public {
        uint256 id = _create(_p(payee, address(tok), 100e18, 100), 0);
        tok.block_(payee, true);
        vm.warp(block.timestamp + 30);
        vm.prank(payer);
        st.cancel(id);
        assertEq(st.owed(address(tok), payee), 30e18);
        assertEq(tok.balanceOf(payer), 1_000_000e18 - 30e18);
        tok.block_(payee, false);
        vm.prank(payee);
        st.claim(address(tok));
        assertEq(tok.balanceOf(payee), 30e18);
    }

    function testClaimNothingReverts() public {
        vm.expectRevert(BullStream.Nothing.selector);
        st.claim(address(0));
    }

    // ---- creation checks / fee quote ----

    function testFeeGoesToTreasury() public {
        _create(_p(payee, address(0), 1 ether, 100), 0.01 ether);
        assertEq(treasury.balance, 0.01 ether);
        assertEq(address(st).balance, 1 ether);
    }

    function testQuoteSingleUse() public {
        BullStream.Params memory p = _p(payee, address(0), 1 ether, 100);
        BullStream.Quote memory q = _quote(p, payer, 0);
        vm.startPrank(payer);
        st.createStream{value: 1 ether}(p, q);
        vm.expectRevert(BullStream.BadQuote.selector);
        st.createStream{value: 1 ether}(p, q);
        vm.stopPrank();
    }

    function testQuoteBindsPayeeAndSchedule() public {
        BullStream.Params memory p = _p(payee, address(0), 1 ether, 100);
        BullStream.Quote memory q = _quote(p, payer, 0);
        BullStream.Params memory evil = _p(address(0xBAD), address(0), 1 ether, 100);
        vm.prank(payer);
        vm.expectRevert(BullStream.BadQuote.selector);
        st.createStream{value: 1 ether}(evil, q);
        BullStream.Params memory longer = _p(payee, address(0), 1 ether, 101);
        vm.prank(payer);
        vm.expectRevert(BullStream.BadQuote.selector);
        st.createStream{value: 1 ether}(longer, q);
    }

    function testQuoteBoundToPayer() public {
        BullStream.Params memory p = _p(payee, address(0), 1 ether, 100);
        BullStream.Quote memory q = _quote(p, payer, 0);
        vm.deal(address(0x99), 5 ether);
        vm.prank(address(0x99));
        vm.expectRevert(BullStream.BadQuote.selector);
        st.createStream{value: 1 ether}(p, q);
    }

    function testExpiredQuoteRejected() public {
        BullStream.Params memory p = _p(payee, address(0), 1 ether, 100);
        BullStream.Quote memory q = _quote(p, payer, 0);
        vm.warp(block.timestamp + 2 hours);
        vm.prank(payer);
        vm.expectRevert(BullStream.BadQuote.selector);
        st.createStream{value: 1 ether}(p, q);
    }

    function testBadInputs() public {
        BullStream.Params memory p = _p(payer, address(0), 1 ether, 100); // payee == payer
        BullStream.Quote memory q = _quote(p, payer, 0);
        vm.startPrank(payer);
        vm.expectRevert(BullStream.BadInput.selector);
        st.createStream{value: 1 ether}(p, q);
        p = _p(payee, address(0), 0, 100); // zero amount
        vm.expectRevert(BullStream.BadInput.selector);
        st.createStream{value: 0}(p, q);
        p = _p(payee, address(0), 1 ether, 0); // zero duration
        vm.expectRevert(BullStream.BadInput.selector);
        st.createStream{value: 1 ether}(p, q);
        p = _p(payee, address(0), 1 ether, uint64(3651 days)); // too long
        vm.expectRevert(BullStream.BadInput.selector);
        st.createStream{value: 1 ether}(p, q);
        vm.stopPrank();
    }

    function testWrongEthValueRejected() public {
        BullStream.Params memory p = _p(payee, address(0), 1 ether, 100);
        BullStream.Quote memory q = _quote(p, payer, 0);
        vm.prank(payer);
        vm.expectRevert(BullStream.WrongAmount.selector);
        st.createStream{value: 0.5 ether}(p, q);
    }

    function testIdsAreSequentialAndIndependent() public {
        uint256 a = _create(_p(payee, address(0), 10 ether, 100), 0);
        uint256 b = _create(_p(address(0xD4), address(0), 20 ether, 200), 0);
        assertEq(b, a + 1);
        vm.warp(block.timestamp + 50);
        vm.prank(payer);
        st.cancel(a);
        assertEq(st.vested(b), 5 ether);
        assertEq(address(st).balance, 20 ether);
    }

    /// Fuzz: payee + payer always get exactly the deposit, nothing stays stuck, whatever the timing.
    function testFuzzCancelConservesFunds(uint96 amount, uint32 dur, uint32 t1, uint32 t2) public {
        amount = uint96(bound(amount, 1, 1e24));
        dur = uint32(bound(dur, 1, 3650 days));
        t1 = uint32(bound(t1, 0, dur));
        t2 = uint32(bound(t2, 0, 2 * uint256(dur)));
        vm.deal(payer, uint256(amount) + 1 ether);
        uint256 payerBefore = payer.balance;
        uint256 id = _create(_p(payee, address(0), amount, dur), 0);
        vm.warp(block.timestamp + t1);
        if (st.withdrawable(id) > 0) st.withdraw(id);
        vm.warp(block.timestamp + t2);
        if (st.stream(id).status == BullStream.Status.Open) {
            vm.prank(payer);
            st.cancel(id);
        } // a stream that fully vested and was withdrawn is already Done: nothing left to cancel
        assertEq(payee.balance + (payer.balance - (payerBefore - amount)), amount);
        assertEq(address(st).balance, 0);
    }
}
