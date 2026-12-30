// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {BullStream} from "../BullStream.sol";
import {BullAgreement} from "../BullAgreement.sol";
import {BullEscrow} from "../BullEscrow.sol";
import "./V5Mocks.sol";

/// ETH receiver used as a payout address. mode 0: returns `size` bytes of data from receive() (size 0 = as much as the gas it was given can pay for); mode 1: consumes all forwarded gas; mode 2: accepts normally.
contract BombReceiver {
    uint256 public mode;
    uint256 public size;

    function set(uint256 m, uint256 s) external { mode = m; size = s; }

    function exec(address target, bytes calldata data, uint256 value) external returns (bool ok) {
        (ok, ) = target.call{value: value}(data);
    }

    /// Largest buffer whose memory expansion this frame can still pay for (about 90% of the gas it was given): the caller, which only keeps 1/64 plus the unspent rest, cannot pay to copy it back.
    function _adaptiveSize(uint256 g) private pure returns (uint256) {
        uint256 target = (g * 9) / 10 * 512;
        uint256 w = target;
        uint256 x = (w + 1) / 2;
        while (x < w) { w = x; x = (target / x + x) / 2; }
        return w * 32;
    }

    receive() external payable {
        uint256 m = mode;
        uint256 s = size;
        if (m == 0 && s == 0) s = _adaptiveSize(gasleft());
        assembly {
            if eq(m, 1) { invalid() }
            if eq(m, 0) { return(0, s) }
        }
    }
}

/// Reference sender that copies the return data into memory (the pattern the bomb targets). Proves the receiver above really is a bomb.
contract NaiveSender {
    function send(address to) external payable returns (uint256 n) {
        (bool ok, bytes memory r) = to.call{value: msg.value}("");
        require(ok, "send");
        n = r.length;
    }
}

/// Payout paths that send native ETH (BullStream, BullAgreement, BullEscrow) must finish with bounded gas when the receiver returns a huge blob
/// or burns all forwarded gas: the unvested / refund part reaches the payer and a failing receiver is credited to owed. BullVesting pays tokens only.
contract BullReturnBombTest is Test {
    BullStream st;
    BullAgreement agr;
    BullEscrow esc;
    OddToken tok;

    address payer = address(0xA1);
    address treasury = address(0x7EA);
    uint256 signerPk = 0xA11CE;
    address signer = vm.addr(signerPk);
    uint256 sellerPk = 0x5E11E4;
    address seller = vm.addr(sellerPk);

    uint256 constant MB = 1 << 20;

    function setUp() public {
        st = new BullStream(treasury, signer);
        agr = new BullAgreement(treasury, signer, address(0xE5C0));
        esc = new BullEscrow(treasury, signer);
        tok = new OddToken();
        vm.deal(payer, 1000 ether);
        tok.mint(seller, 1_000_000 ether);
        vm.prank(seller);
        tok.approve(address(esc), type(uint256).max);
    }

    function _gases() internal pure returns (uint256[3] memory g) {
        g[0] = 5_000_000; g[1] = 10_000_000; g[2] = 30_000_000;
    }

    function _bomb(uint256 mode, uint256 size) internal returns (BombReceiver b) {
        b = new BombReceiver();
        b.set(mode, size);
    }

    // ---- control: the receiver is a real bomb for a sender that copies return data ----

    function testControlNaiveSenderRunsOutOfGas() public {
        NaiveSender n = new NaiveSender();
        BombReceiver b = _bomb(0, 0);
        uint256[2] memory gs = [uint256(10_000_000), 30_000_000];
        for (uint256 i = 0; i < 2; i++) {
            (bool ok, ) = address(n).call{value: 1 wei, gas: gs[i]}(abi.encodeCall(NaiveSender.send, (address(b))));
            assertFalse(ok, "naive sender should run out of gas");
        }
    }

    // ---- BullStream ----

    function _streamParams(address payee, uint256 amount) internal view returns (BullStream.Params memory p) {
        p.payee = payee; p.asset = address(0); p.amount = amount; p.durationSecs = 100;
    }

    function _streamQuote(BullStream.Params memory p, address from) internal view returns (BullStream.Quote memory q) {
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes32 h = keccak256(abi.encode(block.chainid, address(st), from, p.payee, p.arbiter, p.asset, p.amount, p.start, p.durationSecs, uint256(0), exp));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)));
        q = BullStream.Quote(0, exp, abi.encodePacked(r, s, v));
    }

    /// Opens a 10 ETH stream to a fresh EOA payee, who moves it to the bomb with transferPayee (the payer is not asked).
    function _bombStream(uint256 salt, BombReceiver b) internal returns (uint256 id) {
        address payee = address(uint160(0xB000 + salt));
        BullStream.Params memory p = _streamParams(payee, 10 ether);
        BullStream.Quote memory q = _streamQuote(p, payer);
        vm.prank(payer);
        id = st.createStream{value: 10 ether}(p, q);
        vm.prank(payee);
        st.transferPayee(id, address(b));
    }

    function testStreamCancelWithReturnBombPayee() public {
        uint256[3] memory gs = _gases();
        uint256 n;
        for (uint256 s = 0; s <= 1; s++) {
            for (uint256 i = 0; i < 3; i++) {
                BombReceiver b = _bomb(0, s * MB);
                uint256 id = _bombStream(n++, b);
                vm.warp(block.timestamp + 10);
                uint256 before = payer.balance;
                uint256 g0 = gasleft();
                vm.prank(payer);
                st.cancel{gas: gs[i]}(id);
                uint256 used = g0 - gasleft();
                if (s == 1) assertLt(used, 4_000_000, "cancel gas bounded");
                assertEq(uint8(st.stream(id).status), uint8(BullStream.Status.Cancelled));
                assertEq(payer.balance - before, 9 ether, "unvested part back to payer");
                assertEq(address(b).balance + st.owed(address(0), address(b)), 1 ether, "payee share delivered or credited");
            }
        }
    }

    function testStreamCancelWithGasBurningPayeeCreditsOwed() public {
        uint256[3] memory gs = _gases();
        for (uint256 i = 0; i < 3; i++) {
            BombReceiver b = _bomb(1, 0);
            uint256 id = _bombStream(100 + i, b);
            vm.warp(block.timestamp + 10);
            uint256 before = payer.balance;
            vm.prank(payer);
            st.cancel{gas: gs[i]}(id);
            assertEq(uint8(st.stream(id).status), uint8(BullStream.Status.Cancelled));
            assertEq(payer.balance - before, 9 ether);
            assertEq(st.owed(address(0), address(b)), 1 ether, "failed payee send credited");
            assertEq(address(b).balance, 0);
            // the payee collects once it accepts ETH again
            b.set(2, 0);
            assertTrue(b.exec(address(st), abi.encodeCall(BullStream.claim, (address(0))), 0));
            assertEq(address(b).balance, 1 ether);
            assertEq(st.owed(address(0), address(b)), 0);
        }
    }

    function testStreamWithdrawByThirdPartyWithBombPayee() public {
        uint256[3] memory gs = _gases();
        uint256 n;
        for (uint256 m = 0; m < 2; m++) {
            for (uint256 i = 0; i < 3; i++) {
                BombReceiver b = _bomb(m, 0);
                uint256 id = _bombStream(200 + n++, b);
                vm.warp(block.timestamp + 10);
                address anyone = address(0xCAFE);
                vm.prank(anyone);
                st.withdraw{gas: gs[i]}(id);
                assertEq(address(b).balance + st.owed(address(0), address(b)), 1 ether);
                // payer can still cancel afterwards and gets the unvested part
                uint256 before = payer.balance;
                vm.prank(payer);
                st.cancel{gas: gs[i]}(id);
                assertEq(payer.balance - before, 9 ether);
            }
        }
    }

    // ---- BullAgreement ----

    function _agrParams(address to, uint256 amount) internal view returns (BullAgreement.Params memory p) {
        BullAgreement.Condition[] memory cs = new BullAgreement.Condition[](1);
        cs[0] = BullAgreement.Condition(BullAgreement.Kind.TimeAfter, address(0), "", block.timestamp);
        p.payee = to; p.asset = address(0); p.amount = amount; p.expiry = uint64(block.timestamp + 3 days); p.termsHash = keccak256("terms"); p.conditions = cs;
    }

    function _agrQuote(BullAgreement.Params memory p, address from) internal view returns (BullAgreement.Quote memory q) {
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes memory b = abi.encode(block.chainid, address(agr), from, p.payee, p.asset, p.amount);
        b = bytes.concat(b, abi.encode(p.expiry, p.termsHash, keccak256(abi.encode(p.conditions)), uint256(0), exp));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(signerPk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(b))));
        q = BullAgreement.Quote(0, exp, abi.encodePacked(r, sg, v));
    }

    function testAgreementReleaseToBombPayee() public {
        uint256[3] memory gs = _gases();
        for (uint256 m = 0; m < 2; m++) {
            for (uint256 i = 0; i < 3; i++) {
                BombReceiver b = _bomb(m, 0);
                BullAgreement.Params memory p = _agrParams(address(b), 1 ether);
                BullAgreement.Quote memory q = _agrQuote(p, payer);
                vm.prank(payer);
                uint256 id = agr.createAgreement{value: 1 ether}(p, q);
                agr.release{gas: gs[i]}(id);
                assertEq(uint8(agr.agreement(id).status), uint8(BullAgreement.Status.Released));
                assertEq(address(b).balance + agr.owed(address(0), address(b)), 1 ether);
                if (m == 1) assertEq(agr.owed(address(0), address(b)), 1 ether);
            }
        }
    }

    function testAgreementRefundToBombPayer() public {
        uint256[3] memory gs = _gases();
        for (uint256 m = 0; m < 2; m++) {
            for (uint256 i = 0; i < 3; i++) {
                BombReceiver b = _bomb(2, 0);
                vm.deal(address(b), 1 ether);
                BullAgreement.Params memory p = _agrParams(address(0xB2), 1 ether);
                p.conditions[0].value = block.timestamp + 10 days; // never met before the expiry
                BullAgreement.Quote memory q = _agrQuote(p, address(b));
                assertTrue(b.exec(address(agr), abi.encodeCall(BullAgreement.createAgreement, (p, q)), 1 ether));
                b.set(m, 0);
                vm.warp(block.timestamp + 4 days);
                uint256 id = agr.nextId() - 1;
                agr.refund{gas: gs[i]}(id);
                assertEq(uint8(agr.agreement(id).status), uint8(BullAgreement.Status.Refunded));
                assertEq(address(b).balance + agr.owed(address(0), address(b)), 1 ether);
                if (m == 1) assertEq(agr.owed(address(0), address(b)), 1 ether);
            }
        }
    }

    // ---- BullEscrow ----

    function _escParams(address payout) internal view returns (BullEscrow.DealParams memory) {
        return BullEscrow.DealParams(seller, payout, address(0), address(tok), 1_000 ether, address(0), 2 ether, uint64(block.timestamp + 1 days));
    }

    function _escQuote(BullEscrow.DealParams memory p, address from) internal view returns (BullEscrow.Quote memory q) {
        uint64 exp = uint64(block.timestamp + 1 hours);
        bytes32 h = keccak256(abi.encode(block.chainid, address(esc), from, keccak256(abi.encode(p)), uint16(50), exp));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(signerPk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)));
        q = BullEscrow.Quote(50, exp, abi.encodePacked(r, sg, v));
    }

    function _escConsent(BullEscrow.DealParams memory p, address from) internal view returns (BullEscrow.Consent memory c) {
        uint64 validUntil = uint64(block.timestamp + 1 hours);
        bytes32 typehash = keccak256("Consent(address buyer,address seller,address sellerPayout,address buyerReceive,address sellToken,uint256 sellAmount,address payToken,uint256 payAmount,uint64 deadline,uint64 validUntil,uint16 feeBps)");
        bytes memory b = abi.encode(typehash, from, p.seller, p.sellerPayout, p.buyerReceive);
        b = bytes.concat(b, abi.encode(p.sellToken, p.sellAmount, p.payToken, p.payAmount, p.deadline, validUntil, uint16(50)));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(sellerPk, keccak256(abi.encodePacked("\x19\x01", esc.DOMAIN_SEPARATOR(), keccak256(b))));
        c = BullEscrow.Consent(validUntil, abi.encodePacked(r, sg, v));
    }

    function testEscrowSettleToBombSellerPayout() public {
        uint256[3] memory gs = _gases();
        for (uint256 m = 0; m < 2; m++) {
            for (uint256 i = 0; i < 3; i++) {
                BombReceiver b = _bomb(m, 0);
                BullEscrow.DealParams memory p = _escParams(address(b));
                BullEscrow.Quote memory q = _escQuote(p, payer);
                BullEscrow.Consent memory c = _escConsent(p, payer);
                vm.prank(payer);
                uint256 id = esc.createDeal(p, q, c);
                vm.prank(seller);
                esc.fundTokens(id);
                vm.prank(payer);
                esc.fundPayment{value: 2 ether, gas: gs[i]}(id);
                assertEq(uint8(esc.deals(id).status), uint8(BullEscrow.Status.Settled));
                uint256 net = 2 ether - 0.01 ether;
                assertEq(address(b).balance + esc.owed(address(0), address(b)), net);
                if (m == 1) assertEq(esc.owed(address(0), address(b)), net);
            }
        }
    }

    function testEscrowCancelRefundToBombBuyer() public {
        uint256[3] memory gs = _gases();
        for (uint256 m = 0; m < 2; m++) {
            for (uint256 i = 0; i < 3; i++) {
                BombReceiver b = _bomb(2, 0);
                vm.deal(address(b), 2 ether);
                BullEscrow.DealParams memory p = _escParams(address(0));
                BullEscrow.Quote memory q = _escQuote(p, address(b));
                BullEscrow.Consent memory c = _escConsent(p, address(b));
                assertTrue(b.exec(address(esc), abi.encodeCall(BullEscrow.createDeal, (p, q, c)), 0));
                uint256 id = esc.nextId() - 1;
                assertTrue(b.exec(address(esc), abi.encodeCall(BullEscrow.fundPayment, (id)), 2 ether));
                b.set(m, 0);
                vm.prank(seller);
                esc.cancel{gas: gs[i]}(id);
                assertEq(uint8(esc.deals(id).status), uint8(BullEscrow.Status.Cancelled));
                assertEq(address(b).balance + esc.owed(address(0), address(b)), 2 ether);
                if (m == 1) assertEq(esc.owed(address(0), address(b)), 2 ether);
            }
        }
    }
}
