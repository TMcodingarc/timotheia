// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../BullEscrow.sol";
import "./V5Mocks.sol";

contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address t, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[t] += a; return true;
    }
    // Simplified permit for tests: a valid "signature" is v == 27 and r == keccak(owner, spender, value).
    function permit(address o, address sp, uint256 v, uint256 dl, uint8 vv, bytes32 r, bytes32) external {
        require(dl >= block.timestamp && vv == 27 && r == keccak256(abi.encode(o, sp, v)), "bad permit");
        allowance[o][sp] = v;
    }
}

/// A payout address that rejects ETH until it is switched on.
contract Rejecter {
    bool public accept;
    function set(bool a) external { accept = a; }
    receive() external payable { require(accept, "no"); }
    function pull(BullEscrow e) external { e.claim(address(0)); }
}

contract BullEscrowTest is Test {
    BullEscrow esc;
    MockToken tok;
    address buyer = address(0xB1);
    address treasury = address(0x7EA);
    uint256 sellerPk = 0x5E11E4;
    address seller = vm.addr(sellerPk);
    uint256 signerPk = 0xA11CE;
    address signer = vm.addr(signerPk);

    function setUp() public {
        esc = new BullEscrow(treasury, signer);
        tok = new MockToken();
        tok.mint(seller, 1_000 ether);
        vm.deal(buyer, 10 ether);
        vm.prank(seller);
        tok.approve(address(esc), type(uint256).max);
    }

    // ---- helpers ----

    function _params(address sel, address payout, address recv, uint256 sa, uint256 pa) internal view returns (BullEscrow.DealParams memory) {
        return BullEscrow.DealParams(sel, payout, recv, address(tok), sa, address(0), pa, uint64(block.timestamp + 1 days));
    }

    function _quote(BullEscrow.DealParams memory p, address from, uint16 fee) internal view returns (BullEscrow.Quote memory q) {
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes32 h = keccak256(abi.encode(block.chainid, address(esc), from, keccak256(abi.encode(p)), fee, exp));
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(signerPk, digest);
        q = BullEscrow.Quote(fee, exp, abi.encodePacked(r, sg, v));
    }

    /// @dev The v5 consent binds feeBps. Tests that do not care use 50 (0.5%), the fee most of them quote.
    function _consent(BullEscrow.DealParams memory p, address from, uint256 pk) internal view returns (BullEscrow.Consent memory c) {
        return _consentFee(p, from, pk, 50);
    }

    function _consentFee(BullEscrow.DealParams memory p, address from, uint256 pk, uint16 fee) internal view returns (BullEscrow.Consent memory c) {
        uint64 validUntil = uint64(block.timestamp + 1 hours);
        bytes32 typehash = keccak256("Consent(address buyer,address seller,address sellerPayout,address buyerReceive,address sellToken,uint256 sellAmount,address payToken,uint256 payAmount,uint64 deadline,uint64 validUntil,uint16 feeBps)");
        bytes memory b = abi.encode(typehash, from, p.seller, p.sellerPayout, p.buyerReceive);
        b = bytes.concat(b, abi.encode(p.sellToken, p.sellAmount, p.payToken, p.payAmount, p.deadline, validUntil, fee));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", esc.DOMAIN_SEPARATOR(), keccak256(b)));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(pk, digest);
        c = BullEscrow.Consent(validUntil, abi.encodePacked(r, sg, v));
    }

    function _fundSig(uint256 id, address sel, uint256 sa, uint256 permitDeadline, uint256 pk) internal view returns (bytes memory) {
        bytes32 typehash = keccak256("Fund(uint256 id,address seller,address sellToken,uint256 sellAmount,uint256 permitDeadline)");
        bytes32 sh = keccak256(abi.encode(typehash, id, sel, address(tok), sa, permitDeadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", esc.DOMAIN_SEPARATOR(), sh));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(pk, digest);
        return abi.encodePacked(r, sg, v);
    }

    function _create(uint256 sellerKey, address payout, address recv, uint256 sa, uint256 pa, uint16 fee) internal returns (uint256 id) {
        address sel = vm.addr(sellerKey);
        BullEscrow.DealParams memory p = _params(sel, payout, recv, sa, pa);
        BullEscrow.Quote memory q = _quote(p, buyer, fee);
        BullEscrow.Consent memory c = _consentFee(p, buyer, sellerKey, fee);
        vm.prank(buyer);
        id = esc.createDeal(p, q, c);
    }

    function _deal() internal returns (uint256 id) {
        id = _create(sellerPk, address(0), address(0), 1_000 ether, 2 ether, 50); // 0.5% for these tests
    }

    // ---- basic flow ----

    function testSettleBuyerFirst() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); esc.fundTokens(id);
        assertEq(tok.balanceOf(buyer), 1_000 ether);
        assertEq(seller.balance, 2 ether - 0.01 ether);
        assertEq(treasury.balance, 0.01 ether);
        assertEq(uint8(esc.deals(id).status), uint8(BullEscrow.Status.Settled));
    }

    function testSettleSellerFirst() public {
        uint256 id = _deal();
        vm.prank(seller); esc.fundTokens(id);
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        assertEq(tok.balanceOf(buyer), 1_000 ether);
    }

    function testWrongEthAmountReverts() public {
        uint256 id = _deal();
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.WrongAmount.selector);
        esc.fundPayment{value: 1 ether}(id);
    }

    function testOnlyBuyerFundsPayment() public {
        uint256 id = _deal();
        vm.deal(address(0xBAD), 2 ether);
        vm.prank(address(0xBAD));
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.fundPayment{value: 2 ether}(id);
    }

    function testCancelRefundsDeposit() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(buyer); esc.cancel(id);
        assertEq(buyer.balance, 10 ether);
    }

    function testStrangerCannotCancelBeforeDeadline() public {
        uint256 id = _deal();
        vm.prank(address(0xBAD));
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.cancel(id);
    }

    function testAnyoneCancelsAfterDeadline() public {
        uint256 id = _deal();
        vm.prank(seller); esc.fundTokens(id);
        vm.warp(block.timestamp + 2 days);
        vm.prank(address(0xBAD)); esc.cancel(id);
        assertEq(tok.balanceOf(seller), 1_000 ether);
    }

    function testCannotFundAfterDeadline() public {
        uint256 id = _deal();
        vm.warp(block.timestamp + 2 days);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.BadState.selector);
        esc.fundPayment{value: 2 ether}(id);
    }

    function testCannotFundTwice() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.BadState.selector);
        esc.fundPayment{value: 2 ether}(id);
    }

    // ---- bounty: seller consent is checked on-chain ----

    /// 8528ec5fea: the buyer must not be able to change the payout of a seller who did not agree to it.
    function testBuyerCannotRedirectPayout() public {
        BullEscrow.DealParams memory honest = _params(seller, address(0), address(0), 1_000 ether, 2 ether);
        BullEscrow.Consent memory c = _consent(honest, buyer, sellerPk);
        BullEscrow.DealParams memory evil = _params(seller, address(0xBAD), address(0), 1_000 ether, 2 ether);
        BullEscrow.Quote memory q = _quote(evil, buyer, 50);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.createDeal(evil, q, c);
    }

    /// 0e0eb102ba: no deal without the seller's signature (a wrong signer is not enough).
    function testDealNeedsTheSellersSignature() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1_000 ether, 2 ether);
        BullEscrow.Quote memory q = _quote(p, buyer, 50);
        BullEscrow.Consent memory c = _consent(p, buyer, 0xBAD1);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.createDeal(p, q, c);
    }

    function testConsentIsBoundToTheBuyer() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1_000 ether, 2 ether);
        BullEscrow.Consent memory c = _consent(p, address(0xCAFE), sellerPk); // seller agreed to another buyer
        BullEscrow.Quote memory q = _quote(p, buyer, 50);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.createDeal(p, q, c);
    }

    function testConsentExpires() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1_000 ether, 2 ether);
        BullEscrow.Consent memory c = _consent(p, buyer, sellerPk);
        BullEscrow.Quote memory q = _quote(p, buyer, 50);
        vm.warp(block.timestamp + 2 hours); // quote is valid 1h too, so make a fresh quote
        q = _quote(p, buyer, 50);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.createDeal(p, q, c);
    }

    /// 96338383dd / 0527cddcaf(A): one quote and one consent open exactly one deal.
    function testQuoteAndConsentWorkOnce() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1_000 ether, 2 ether);
        BullEscrow.Quote memory q = _quote(p, buyer, 50);
        BullEscrow.Consent memory c = _consent(p, buyer, sellerPk);
        vm.prank(buyer); esc.createDeal(p, q, c);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.BadQuote.selector);
        esc.createDeal(p, q, c);
        // a fresh quote with the same consent still fails
        vm.warp(block.timestamp + 1);
        BullEscrow.Quote memory q2 = _quote(p, buyer, 50);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.createDeal(p, q2, c);
    }

    // ---- bounty: permit funding is bound to the deal ----

    /// bb2cff0ac4, 7458add98b, 9785ed6547, ccf44eac5e: a stranger cannot fund with a permit unless the seller signed for THIS deal.
    function testStrangerNeedsTheSellersFundSignature() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); tok.approve(address(esc), 0); // no allowance: only a permit can pay
        bytes32 r = keccak256(abi.encode(seller, address(esc), uint256(1_000 ether)));
        uint256 dl = block.timestamp + 1 hours;
        vm.prank(address(0xBAD));
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.fundTokensWithPermit(id, dl, 27, r, bytes32(0), hex"");
    }

    function testFundSignatureForAnotherDealIsRejected() public {
        uint256 idA = _deal();
        uint256 idB = _create(sellerPk, address(0), address(0), 1_000 ether, 1 ether, 50); // same seller, token, amount, other price
        vm.prank(buyer); esc.fundPayment{value: 1 ether}(idB);
        vm.prank(seller); tok.approve(address(esc), 0);
        bytes32 r = keccak256(abi.encode(seller, address(esc), uint256(1_000 ether)));
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sigForA = _fundSig(idA, seller, 1_000 ether, dl, sellerPk);
        vm.prank(address(0xE1A7));
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.fundTokensWithPermit(idB, dl, 27, r, bytes32(0), sigForA);
    }

    function testRelayerFundsWithTheSellersSignatureForThisDeal() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); tok.approve(address(esc), 0);
        bytes32 r = keccak256(abi.encode(seller, address(esc), uint256(1_000 ether)));
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _fundSig(id, seller, 1_000 ether, dl, sellerPk);
        vm.prank(address(0xE1A7));
        esc.fundTokensWithPermit(id, dl, 27, r, bytes32(0), sig);
        assertEq(tok.balanceOf(buyer), 1_000 ether);
    }

    /// bb2cff0ac4 variant: a failed permit never lets a stranger use an old allowance.
    function test_RevertWhen_FailedPermitUsesAnOldAllowanceForAStranger() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        // the seller still has an unlimited allowance from setUp
        vm.prank(address(0xBAD));
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.fundTokensWithPermit(id, 0, 0, bytes32(0), bytes32(0), hex"");
    }

    /// A8: a front-run permit makes the relayer's own permit call fail, but the allowance is already set, so the valid Fund signature still works.
    function testFrontRunPermitDoesNotBlockTheRelayer() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        // allowance already exists (front-runner used the permit); the relayer's permit data is now invalid
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _fundSig(id, seller, 1_000 ether, dl, sellerPk);
        vm.prank(address(0xE1A7));
        esc.fundTokensWithPermit(id, dl, 0, bytes32(0), bytes32(0), sig);
        assertEq(tok.balanceOf(buyer), 1_000 ether);
    }

    /// A8 safety: a front-run permit with a missing or wrong Fund signature still gets a stranger nothing.
    function testAllowanceAloneNeverLetsAStrangerFund() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory wrong = _fundSig(id, seller, 1_000 ether, dl, 0xBEEF);
        vm.prank(address(0xBAD));
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.fundTokensWithPermit(id, dl, 0, bytes32(0), bytes32(0), wrong);
    }

    function testSellerCanStillFundWithAFailedPermitAndAnAllowance() public {
        uint256 id = _deal();
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller);
        esc.fundTokensWithPermit(id, 0, 0, bytes32(0), bytes32(0), hex"");
        assertEq(tok.balanceOf(buyer), 1_000 ether);
    }

    // ---- bounty: a payout that rejects ETH cannot lock the deal ----

    /// 3e640c9533
    function testPayoutThatRejectsEthIsCreditedAndClaimable() public {
        Rejecter rej = new Rejecter();
        uint256 id = _create(sellerPk, address(rej), address(0), 1_000 ether, 2 ether, 50);
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); esc.fundTokens(id);
        assertEq(uint8(esc.deals(id).status), uint8(BullEscrow.Status.Settled));
        assertEq(esc.owed(address(0), address(rej)), 2 ether - 0.01 ether);
        rej.set(true);
        rej.pull(esc);
        assertEq(address(rej).balance, 2 ether - 0.01 ether);
        assertEq(esc.owed(address(0), address(rej)), 0);
    }

    // ---- Ghost mode ----

    function testGhostPayoutGoesToSeparateAddress() public {
        address payout = address(0x9057);
        address receive_ = address(0xBEEF);
        uint256 id = _create(sellerPk, payout, receive_, 1_000 ether, 2 ether, 50);
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); esc.fundTokens(id);
        assertEq(payout.balance, 2 ether - 0.01 ether);
        assertEq(seller.balance, 0);
        assertEq(tok.balanceOf(receive_), 1_000 ether);
        assertEq(tok.balanceOf(buyer), 0);
    }

    function testCannotPayoutToContract() public {
        BullEscrow.DealParams memory p = _params(seller, address(esc), address(0), 1 ether, 1 ether);
        BullEscrow.Quote memory q = _quote(p, buyer, 50);
        BullEscrow.Consent memory c = _consent(p, buyer, sellerPk);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.BadInput.selector);
        esc.createDeal(p, q, c);
    }

    // ---- Fee quote ----

    function testFeeAboveCapReverts() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1 ether, 1 ether);
        BullEscrow.Quote memory q = _quote(p, buyer, 251);
        BullEscrow.Consent memory c = _consent(p, buyer, sellerPk);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.BadQuote.selector);
        esc.createDeal(p, q, c);
    }

    function testQuoteFromWrongSignerReverts() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1 ether, 1 ether);
        BullEscrow.Quote memory q = _quote(p, buyer, 50);
        BullEscrow.Consent memory c = _consent(p, buyer, sellerPk);
        q.sig[10] = bytes1(uint8(q.sig[10]) ^ 0xff); // corrupt it
        vm.prank(buyer);
        vm.expectRevert();
        esc.createDeal(p, q, c);
    }

    function testQuoteCannotBeReusedWithOtherParams() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1 ether, 1 ether);
        BullEscrow.Quote memory q = _quote(p, buyer, 50);
        p.payAmount = 100 ether; // different deal, same quote
        BullEscrow.Consent memory c = _consent(p, buyer, sellerPk);
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.BadQuote.selector);
        esc.createDeal(p, q, c);
    }

    function testQuoteBoundToBuyer() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1 ether, 1 ether);
        BullEscrow.Quote memory q = _quote(p, buyer, 0);
        BullEscrow.Consent memory c = _consent(p, address(0xBAD), sellerPk);
        vm.prank(address(0xBAD));
        vm.expectRevert(BullEscrow.BadQuote.selector);
        esc.createDeal(p, q, c);
    }

    function testTieredFeeIsApplied() public {
        uint256 id = _create(sellerPk, address(0), address(0), 1_000 ether, 2 ether, 200); // 2%
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); esc.fundTokens(id);
        assertEq(treasury.balance, 0.04 ether);
        assertEq(seller.balance, 1.96 ether);
    }

    // ---- v5 ----

    /// A7: the seller's consent binds the fee. A quote with another feeBps than the one the seller signed is refused.
    function testConsentBindsFeeBps() public {
        BullEscrow.DealParams memory p = _params(seller, address(0), address(0), 1_000 ether, 2 ether);
        BullEscrow.Consent memory c = _consentFee(p, buyer, sellerPk, 50);   // seller agreed to 0.5%
        BullEscrow.Quote memory q = _quote(p, buyer, 200);                   // quote says 2%
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.NotParty.selector);
        esc.createDeal(p, q, c);
        q = _quote(p, buyer, 50);                                            // the agreed fee works
        vm.prank(buyer);
        esc.createDeal(p, q, c);
    }

    function testDomainVersionIsFive() public {
        bytes32 domainTypehash = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
        assertEq(esc.DOMAIN_SEPARATOR(), keccak256(abi.encode(domainTypehash, keccak256("BullEscrow"), keccak256("5"), block.chainid, address(esc))));
    }

    /// An account that rejects ETH can pull its credit to another wallet with claimTo.
    function testClaimToSendsEthToAnotherWallet() public {
        V5Rejecter rej = new V5Rejecter();
        uint256 id = _create(sellerPk, address(rej), address(0), 1_000 ether, 2 ether, 50);
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); esc.fundTokens(id);
        assertEq(esc.owed(address(0), address(rej)), 2 ether - 0.01 ether);
        bool bad = rej.call_(address(esc), abi.encodeWithSelector(esc.claim.selector, address(0)));
        assertFalse(bad);                                                    // still rejecting: clean failure, credit intact
        assertEq(esc.owed(address(0), address(rej)), 2 ether - 0.01 ether);
        address other = address(0xC4);
        bool ok = rej.call_(address(esc), abi.encodeWithSelector(esc.claimTo.selector, address(0), other));
        assertTrue(ok);
        assertEq(other.balance, 2 ether - 0.01 ether);
    }

    function _oddDeal(OddToken o) internal returns (uint256 id) {
        o.mint(seller, 1_000 ether);
        vm.prank(seller);
        o.approve(address(esc), type(uint256).max);
        BullEscrow.DealParams memory p = BullEscrow.DealParams(seller, address(0), address(0), address(o), 1_000 ether, address(0), 2 ether, uint64(block.timestamp + 1 days));
        BullEscrow.Quote memory q = _quote(p, buyer, 50);
        BullEscrow.Consent memory c = _consentFee(p, buyer, sellerPk, 50);
        vm.prank(buyer);
        id = esc.createDeal(p, q, c);
    }

    /// #1881: malformed return data of the sell token must not stop the settlement.
    function testMalformedReturnDataTokenStillSettles() public {
        OddToken o = new OddToken();
        uint256 id = _oddDeal(o);
        o.setMode(1);
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); esc.fundTokens(id);
        assertEq(uint8(esc.deals(id).status), uint8(BullEscrow.Status.Settled));
        assertEq(o.balanceOf(buyer), 1_000 ether);
        assertEq(esc.owed(address(o), buyer), 0);
    }

    /// #936: a token that answers true without moving anything is credited, not counted as delivered.
    function testLyingTokenIsCreditedAtSettlement() public {
        OddToken o = new OddToken();
        uint256 id = _oddDeal(o);
        o.setMode(2);
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); esc.fundTokens(id);
        assertEq(uint8(esc.deals(id).status), uint8(BullEscrow.Status.Settled));
        assertEq(o.balanceOf(buyer), 0);
        assertEq(esc.owed(address(o), buyer), 1_000 ether);
        assertEq(seller.balance, 2 ether - 0.01 ether);                      // the ETH side was paid
        vm.prank(buyer);
        vm.expectRevert(BullEscrow.TransferFailed.selector);
        esc.claim(address(o));
        assertEq(esc.owed(address(o), buyer), 1_000 ether);
    }

    /// A blocklisted buyer cannot lock the settlement or the seller's proceeds.
    function testBlockedTokenReceiverCannotLockSettlement() public {
        OddToken o = new OddToken();
        uint256 id = _oddDeal(o);
        o.setBlocked(buyer, true);
        vm.prank(buyer); esc.fundPayment{value: 2 ether}(id);
        vm.prank(seller); esc.fundTokens(id);
        assertEq(uint8(esc.deals(id).status), uint8(BullEscrow.Status.Settled));
        assertEq(esc.owed(address(o), buyer), 1_000 ether);
        assertEq(seller.balance, 2 ether - 0.01 ether);
        address other = address(0xC4);
        vm.prank(buyer);
        esc.claimTo(address(o), other);
        assertEq(o.balanceOf(other), 1_000 ether);
    }
}
