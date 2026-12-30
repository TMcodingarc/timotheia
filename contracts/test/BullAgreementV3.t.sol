// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../BullAgreement.sol";

contract RejectsEth {
    bool public accept;
    function set(bool a) external { accept = a; }
    receive() external payable { require(accept, "no"); }
    function pull(BullAgreement a) external { a.claim(address(0)); }
}

contract PriceFeed {
    uint256 public px;
    function set(uint256 v) external { px = v; }
}

contract BullAgreementV3Test is Test {
    BullAgreement agr;
    address payer = address(0xA1);
    address payee = address(0xB2);
    address treasury = address(0x7EA);
    uint256 signerPk = 0xA11CE;
    address signer = vm.addr(signerPk);

    function setUp() public {
        agr = new BullAgreement(treasury, signer, address(0xE5C0));
        vm.deal(payer, 100 ether);
    }

    function _params(address to, BullAgreement.Condition[] memory cs) internal view returns (BullAgreement.Params memory p) {
        p.payee = to; p.asset = address(0); p.amount = 1 ether; p.expiry = uint64(block.timestamp + 3 days); p.termsHash = keccak256("terms"); p.conditions = cs;
    }

    function _quote(BullAgreement.Params memory p, address from) internal view returns (BullAgreement.Quote memory q) {
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes memory b = abi.encode(block.chainid, address(agr), from, p.payee, p.asset, p.amount);
        b = bytes.concat(b, abi.encode(p.expiry, p.termsHash, keccak256(abi.encode(p.conditions)), uint256(0), exp));
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(b)));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(signerPk, digest);
        q = BullAgreement.Quote(0, exp, abi.encodePacked(r, sg, v));
    }

    function _time(uint256 at) internal pure returns (BullAgreement.Condition[] memory cs) {
        cs = new BullAgreement.Condition[](1);
        cs[0] = BullAgreement.Condition(BullAgreement.Kind.TimeAfter, address(0), "", at);
    }

    function _create(BullAgreement.Params memory p) internal returns (uint256 id) {
        BullAgreement.Quote memory q = _quote(p, payer);
        vm.prank(payer);
        id = agr.createAgreement{value: p.amount}(p, q);
    }

    function testReleaseAfterTime() public {
        uint256 id = _create(_params(payee, _time(block.timestamp + 1 hours)));
        vm.warp(block.timestamp + 2 hours);
        agr.release(id);
        assertEq(payee.balance, 1 ether);
    }

    /// 0e1ced4335, 00928c5556, f74a19800e: duplicate quorum voters are rejected by the contract.
    function testDuplicateQuorumVotersRejected() public {
        address[] memory who = new address[](2);
        who[0] = address(0xC3); who[1] = address(0xC3);
        BullAgreement.Condition[] memory cs = new BullAgreement.Condition[](1);
        cs[0] = BullAgreement.Condition(BullAgreement.Kind.Quorum, address(0), abi.encode(who), 2);
        BullAgreement.Params memory p = _params(payee, cs);
        BullAgreement.Quote memory q = _quote(p, payer);
        vm.prank(payer);
        vm.expectRevert(BullAgreement.BadInput.selector);
        agr.createAgreement{value: 1 ether}(p, q);
    }

    /// 0527cddcaf(C): the payer cannot be the payee.
    function testPayerCannotBePayee() public {
        BullAgreement.Params memory p = _params(payer, _time(block.timestamp));
        BullAgreement.Quote memory q = _quote(p, payer);
        vm.prank(payer);
        vm.expectRevert(BullAgreement.BadInput.selector);
        agr.createAgreement{value: 1 ether}(p, q);
    }

    /// 0e1ced4335: the fee quote binds the payee and every condition, so calldata cannot be swapped.
    function testQuoteBindsPayeeAndConditions() public {
        BullAgreement.Params memory p = _params(payee, _time(block.timestamp + 1 hours));
        BullAgreement.Quote memory q = _quote(p, payer);
        p.payee = address(0xDEAD);
        vm.prank(payer);
        vm.expectRevert(BullAgreement.BadQuote.selector);
        agr.createAgreement{value: 1 ether}(p, q);

        BullAgreement.Params memory p2 = _params(payee, _time(block.timestamp + 1 hours));
        BullAgreement.Quote memory q2 = _quote(p2, payer);
        p2.conditions[0].value = 0; // pay immediately
        vm.prank(payer);
        vm.expectRevert(BullAgreement.BadQuote.selector);
        agr.createAgreement{value: 1 ether}(p2, q2);
    }

    function testQuoteWorksOnce() public {
        BullAgreement.Params memory p = _params(payee, _time(block.timestamp + 1 hours));
        BullAgreement.Quote memory q = _quote(p, payer);
        vm.prank(payer); agr.createAgreement{value: 1 ether}(p, q);
        vm.prank(payer);
        vm.expectRevert(BullAgreement.BadQuote.selector);
        agr.createAgreement{value: 1 ether}(p, q);
    }

    /// 69373d6b51, 32d7af8bb6, 5f6064dae3: an objection is only possible inside the window.
    function testLateObjectionIsRejected() public {
        BullAgreement.Condition[] memory cs = new BullAgreement.Condition[](1);
        cs[0] = BullAgreement.Condition(BullAgreement.Kind.Unless, payer, "", block.timestamp + 1 hours);
        uint256 id = _create(_params(payee, cs));
        vm.warp(block.timestamp + 1 hours + 1);
        vm.prank(payer);
        vm.expectRevert(BullAgreement.BadState.selector);
        agr.object(id, 0);
        agr.release(id);
        assertEq(payee.balance, 1 ether);
    }

    function testObjectionInsideTheWindowBlocksRelease() public {
        BullAgreement.Condition[] memory cs = new BullAgreement.Condition[](1);
        cs[0] = BullAgreement.Condition(BullAgreement.Kind.Unless, payer, "", block.timestamp + 1 hours);
        uint256 id = _create(_params(payee, cs));
        vm.prank(payer); agr.object(id, 0);
        vm.warp(block.timestamp + 2 hours);
        vm.expectRevert(BullAgreement.NotMet.selector);
        agr.release(id);
    }

    /// 3e640c9533: a payee that rejects ETH cannot lock the agreement.
    function testPayeeThatRejectsEthIsCredited() public {
        RejectsEth rej = new RejectsEth();
        uint256 id = _create(_params(address(rej), _time(block.timestamp)));
        agr.release(id);
        assertEq(uint8(agr.agreement(id).status), uint8(BullAgreement.Status.Released));
        assertEq(agr.owed(address(0), address(rej)), 1 ether);
        rej.set(true);
        rej.pull(agr);
        assertEq(address(rej).balance, 1 ether);
    }

    function _held(PriceFeed f, uint256 min) internal returns (uint256 id) {
        BullAgreement.Condition[] memory cs = new BullAgreement.Condition[](1);
        cs[0] = BullAgreement.Condition(BullAgreement.Kind.CallGteHeld, address(f), abi.encodeWithSignature("px()"), min);
        id = _create(_params(payee, cs));
    }

    /// Held condition: must be seen true by poke() and stay true for HOLD seconds.
    function testHeldConditionMaturesAfterHold() public {
        PriceFeed f = new PriceFeed();
        f.set(100);
        uint256 id = _held(f, 100);
        vm.expectRevert(BullAgreement.NotMet.selector);
        agr.release(id);                       // never poked
        agr.poke(id, 0);
        vm.warp(block.timestamp + 290); agr.poke(id, 0);
        vm.warp(block.timestamp + 290); agr.poke(id, 0);
        vm.warp(block.timestamp + 19);
        vm.expectRevert(BullAgreement.NotMet.selector);
        agr.release(id);                       // 599s since the first poke: not held long enough
        vm.warp(block.timestamp + 1);
        agr.release(id);
        assertEq(payee.balance, 1 ether);
    }

    /// A real dip resets the hold.
    function testHeldConditionResetsWhenFalse() public {
        PriceFeed f = new PriceFeed();
        f.set(100);
        uint256 id = _held(f, 100);
        agr.poke(id, 0);
        f.set(50);
        agr.poke(id, 0);
        assertEq(agr.since(id, 0), 0);
        f.set(100);
        vm.warp(block.timestamp + agr.HOLD() + 1);
        vm.expectRevert(BullAgreement.NotMet.selector);
        agr.release(id);                       // since is 0 again, needs a new poke
    }

    /// Two brief spikes with a long gap between them must not add up to a hold.
    function testGapBetweenPokesRestartsTheHold() public {
        PriceFeed f = new PriceFeed();
        f.set(100);
        uint256 id = _held(f, 100);
        agr.poke(id, 0);                       // spike 1
        f.set(0);
        vm.warp(block.timestamp + 400);        // nobody pokes, price is low in between
        f.set(100);
        agr.poke(id, 0);                       // spike 2: gap > MAX_GAP, hold restarts here
        vm.warp(block.timestamp + 250);
        agr.poke(id, 0);
        vm.warp(block.timestamp + 250);
        vm.expectRevert(BullAgreement.NotMet.selector);
        agr.release(id);                       // only 500s since the restart, and the last poke is older than the gap
    }

    /// A1: a caller that starves poke of gas must not be able to reset a running hold.
    function testPokeWithTooLittleGasReverts() public {
        PriceFeed f = new PriceFeed();
        f.set(100);
        uint256 id = _held(f, 100);
        agr.poke(id, 0);
        uint64 t0 = agr.since(id, 0);
        assertGt(t0, 0);
        (bool ok, ) = address(agr).call{gas: 90_000}(abi.encodeWithSelector(agr.poke.selector, id, 0));
        assertFalse(ok);
        assertEq(agr.since(id, 0), t0);        // hold intact
    }
}
