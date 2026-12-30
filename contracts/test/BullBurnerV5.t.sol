// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../BullBurner.sol";

contract BToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address t, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[t] += a; return true;
    }
}

contract BWeth is BToken {
    function withdraw(uint256 a) external {
        balanceOf[msg.sender] -= a;
        (bool ok, ) = msg.sender.call{value: a}("");
        require(ok, "eth");
    }
    receive() external payable {}
}

/// Prices of the fake pools, in the same 1e18 scale the burner uses.
contract BWorld {
    uint256 public bullPerEth; // raw BULL per 1e18 wei
    uint256 public usdgRate;   // wei per raw USDG unit, 1e18 scale
    function set(uint256 b, uint256 u) external { bullPerEth = b; usdgRate = u; }
}

/// Stands in for the Uniswap v3 SwapRouter02 at the address the burner hard-codes (installed with vm.etch; only immutables, no storage).
contract BMockV3Router {
    struct P { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }
    BWorld immutable world;
    BToken immutable usdg;
    BWeth immutable weth;
    constructor(BWorld w, BToken u, BWeth e) { world = w; usdg = u; weth = e; }
    function WETH9() external view returns (address) { return address(weth); }
    function exactInputSingle(P calldata p) external payable returns (uint256 out) {
        usdg.transferFrom(msg.sender, address(this), p.amountIn);
        out = (p.amountIn * world.usdgRate()) / 1e18;
        require(out >= p.amountOutMinimum, "too little");
        weth.mint(p.recipient, out);
    }
}

/// Stands in for the Universal Router.
contract BMockUR {
    struct Key { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }
    struct ExIn { Key poolKey; bool zeroForOne; uint128 amountIn; uint128 amountOutMinimum; bytes hookData; }
    BWorld immutable world;
    BToken immutable bull;
    constructor(BWorld w, BToken b) { world = w; bull = b; }
    function execute(bytes calldata, bytes[] calldata inputs, uint256) external payable {
        (, bytes[] memory params) = abi.decode(inputs[0], (bytes, bytes[]));
        ExIn memory e = abi.decode(params[0], (ExIn));
        uint256 out = (msg.value * world.bullPerEth()) / 1e18;
        require(out >= e.amountOutMinimum, "too little");
        bull.mint(msg.sender, out);
    }
}

contract BullBurnerV5Test is Test {
    address constant UR = 0x8876789976dEcBfCbBbe364623C63652db8C0904;
    address constant V3 = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;

    BullBurner burner;
    BToken bull;
    BToken usdg;
    BWeth weth;
    BWorld world;
    address keeper = address(0x4B);
    address stranger = address(0x5A);

    function setUp() public {
        world = new BWorld();
        bull = new BToken();
        usdg = new BToken();
        weth = new BWeth();
        vm.deal(address(weth), 1_000 ether);
        world.set(1000e18, 3e26); // 1000 BULL per ETH, 1 USDG (1e6 raw) = 3e14 wei
        vm.etch(V3, address(new BMockV3Router(world, usdg, weth)).code);
        vm.etch(UR, address(new BMockUR(world, bull)).code);
        burner = new BullBurner(keeper, address(bull), address(usdg), 0, 200, address(0), 500);
    }

    function _keeperBurn(uint256 ethAmount) internal {
        vm.deal(address(burner), address(burner).balance + ethAmount);
        vm.prank(keeper);
        burner.burn(0, 0);
    }

    function testOnlyKeeperCanBurn() public {
        vm.deal(address(burner), 1 ether);
        vm.prank(stranger);
        vm.expectRevert(BullBurner.NotAllowed.selector);
        burner.burn(0, 0);
        vm.warp(block.timestamp + 30 days);   // time does not open burn() any more
        vm.prank(stranger);
        vm.expectRevert(BullBurner.NotAllowed.selector);
        burner.burn(0, 0);
    }

    function testKeeperBurnBuysAndBurnsAndSetsTheReferenceRate() public {
        _keeperBurn(1 ether);
        assertEq(bull.balanceOf(DEAD), 1000e18);
        assertEq(burner.totalBurned(), 1000e18);
        assertEq(burner.totalEthSpent(), 1 ether);
        assertEq(burner.lastRate(), 1000e18);
    }

    /// A6: BULL sent to the burner is burned but never raises the reference rate.
    function testDonatedBullDoesNotInflateLastRate() public {
        bull.mint(address(burner), 1_000_000e18);
        _keeperBurn(1 ether);
        assertEq(burner.lastRate(), 1000e18);
        assertEq(burner.totalBurned(), 1_001_000e18);
        assertEq(bull.balanceOf(DEAD), 1_001_000e18);
    }

    function testDonatedBullAloneCanBeBurnedAndLeavesTheRateAlone() public {
        _keeperBurn(1 ether);
        bull.mint(address(burner), 5e18);
        vm.prank(keeper);
        burner.burn(0, 0);
        assertEq(burner.lastRate(), 1000e18);
    }

    function testDustEthDoesNotMoveTheRate() public {
        _keeperBurn(1 ether);
        world.set(1_000_000e18, 3e26);
        _keeperBurn(1e12);                    // below MIN_RATE_ETH
        assertEq(burner.lastRate(), 1000e18);
    }

    function testReferenceRateIsAMovingAverage() public {
        _keeperBurn(1 ether);
        world.set(2000e18, 3e26);
        _keeperBurn(1 ether);
        assertEq(burner.lastRate(), (1000e18 * 3 + 2000e18) / 4);
    }

    // ---- rescue ----

    function testRescueNeedsTheIdleTimeAndAReferenceRate() public {
        vm.deal(address(burner), 1 ether);
        vm.warp(block.timestamp + 8 days);
        vm.prank(stranger);
        vm.expectRevert(BullBurner.NotAllowed.selector);
        burner.rescue(0, 0);                  // the keeper never set a rate
        _keeperBurn(1 ether);
        vm.deal(address(burner), 1 ether);
        vm.warp(block.timestamp + 6 days);
        vm.prank(stranger);
        vm.expectRevert(BullBurner.NotAllowed.selector);
        burner.rescue(0, 0);                  // not idle long enough
    }

    function testRescueBurnsAtAFairPrice() public {
        _keeperBurn(1 ether);
        vm.deal(address(burner), 2 ether);
        vm.warp(block.timestamp + 8 days);
        vm.prank(stranger);
        burner.rescue(0, 0);
        assertEq(bull.balanceOf(DEAD), 1000e18 + 2000e18);
        assertEq(burner.lastRate(), 1000e18);  // rescue never changes the reference
    }

    function testRescueRefusesAPriceMuchWorseThanTheReference() public {
        _keeperBurn(1 ether);
        vm.deal(address(burner), 1 ether);
        world.set(700e18, 3e26);               // 30% worse (sandwiched or crashed): below the 85% floor
        vm.warp(block.timestamp + 8 days);
        vm.prank(stranger);
        vm.expectRevert();
        burner.rescue(0, 0);                   // the caller's minimum of 0 cannot lower the floor
        assertEq(address(burner).balance, 1 ether);
    }

    function testRescueAcceptsASmallDrift() public {
        _keeperBurn(1 ether);
        vm.deal(address(burner), 1 ether);
        world.set(900e18, 3e26);               // 10% worse: inside the 15% slippage
        vm.warp(block.timestamp + 8 days);
        vm.prank(stranger);
        burner.rescue(0, 0);
        assertEq(bull.balanceOf(DEAD), 1000e18 + 900e18);
    }

    function testRescueCallerCanOnlyRaiseTheFloor() public {
        _keeperBurn(1 ether);
        vm.deal(address(burner), 1 ether);
        vm.warp(block.timestamp + 8 days);
        vm.prank(stranger);
        vm.expectRevert();
        burner.rescue(0, 1001e18);             // asks for more than the pool gives
    }

    // ---- USDG ----

    function testKeeperSwapsUsdgAndSetsTheUsdgRate() public {
        usdg.mint(address(burner), 10e6);      // 10 USDG
        vm.prank(keeper);
        burner.burn(0, 0);
        assertEq(burner.usdgRate(), 3e26);
        assertEq(bull.balanceOf(DEAD), 3e15 * 1000);   // 10 USDG = 3e15 wei = 3e18 raw BULL at 1000 BULL per ETH
        assertEq(usdg.balanceOf(address(burner)), 0);
    }

    function testRescueSwapsUsdgOnlyWithAReference() public {
        _keeperBurn(1 ether);                  // BULL rate set, USDG rate still 0
        usdg.mint(address(burner), 10e6);
        vm.deal(address(burner), 1 ether);
        vm.warp(block.timestamp + 8 days);
        vm.prank(stranger);
        burner.rescue(0, 0);
        assertEq(usdg.balanceOf(address(burner)), 10e6); // untouched: no USDG reference yet

        vm.prank(keeper);
        burner.burn(0, 0);                      // keeper handles USDG, sets the rate
        assertEq(burner.usdgRate(), 3e26);
        usdg.mint(address(burner), 10e6);
        vm.deal(address(burner), 1 ether);
        vm.warp(block.timestamp + 8 days);
        vm.prank(stranger);
        burner.rescue(0, 0);
        assertEq(usdg.balanceOf(address(burner)), 0);
    }

    function testRescueRefusesABadUsdgPrice() public {
        usdg.mint(address(burner), 10e6);
        _keeperBurn(1 ether);                   // sets both rates
        usdg.mint(address(burner), 10e6);
        world.set(1000e18, 1e26);               // USDG route pays a third
        vm.warp(block.timestamp + 8 days);
        vm.prank(stranger);
        vm.expectRevert();
        burner.rescue(0, 0);
    }
}
