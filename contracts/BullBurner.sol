// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
}

interface IWETH {
    function withdraw(uint256) external;
    function balanceOf(address) external view returns (uint256);
}

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
    function WETH9() external view returns (address);
}

/// @title BullBurner
/// @notice The treasury of Bull. Every fee the escrow takes lands here. Fees paid in USDG are swapped to ETH (Uniswap v3),
///         then all ETH is swapped into BULL on the BULL/ETH Uniswap v4 pool, and all BULL is sent to the dead address.
///         No owner, no admin, no withdraw function: the only thing this contract can do with money is buy and burn BULL.
/// @dev    v5: burn() is keeper-only. If the keeper is lost, anyone can call rescue() after RESCUE_AFTER without a burn. rescue() cannot pick its
///         own price: the minimum it accepts is a floor derived from a reference rate (an exponential moving average of the rates the keeper
///         really got, see lastRate / usdgRate), minus RESCUE_SLIPPAGE_BPS. The reference rates are measured from the swap output itself (balance
///         delta), so BULL donated to this contract can never inflate them. This is not an on-chain TWAP: Uniswap v4 pools keep no price history.
contract BullBurner {
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    // Uniswap v4 router actions (v4-periphery Actions.sol) and the Universal Router command that carries them.
    uint8 private constant V4_SWAP = 0x10;
    uint8 private constant SWAP_EXACT_IN_SINGLE = 0x06;
    uint8 private constant SETTLE_ALL = 0x0c;
    uint8 private constant TAKE_ALL = 0x0f;

    struct PoolKey {
        address currency0;
        address currency1;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
    }

    struct ExactInputSingleParams {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 amountIn;
        uint128 amountOutMinimum;
        bytes hookData;
    }

    // Uniswap deployments on Robinhood Chain (chain 4663).
    IUniversalRouter public constant universalRouter = IUniversalRouter(0x8876789976dEcBfCbBbe364623C63652db8C0904);
    ISwapRouter02 public constant swapRouterV3 = ISwapRouter02(0xCaf681a66D020601342297493863E78C959E5cb2);

    /// @notice Bull's keeper wallet. It picks the minimum amounts for each swap (protects against price manipulation).
    address public immutable keeper;
    address public immutable bull;
    address public immutable usdg;
    address public immutable weth;
    uint24 public immutable v3Fee; // fee tier of the WETH/USDG Uniswap v3 pool
    uint24 public immutable v4Fee; // BULL/ETH Uniswap v4 pool
    int24 public immutable v4TickSpacing;
    address public immutable v4Hooks;

    /// @notice If the keeper has not burned for this long, anyone can call rescue(). This keeps fees from ever being stuck for good.
    uint256 public constant RESCUE_AFTER = 7 days;
    /// @notice rescue() accepts at most this much below the reference rate (1500 = 15%).
    uint256 public constant RESCUE_SLIPPAGE_BPS = 1500;
    uint256 public constant MIN_USDG_SWAP = 1_000_000; // 1 USDG (6 decimals). Smaller amounts wait for the next burn.
    uint256 public constant MIN_RATE_ETH = 1e15;       // 0.001 ETH. Smaller swaps do not update the reference rates (dust cannot move them).

    uint256 public totalBurned; // BULL burned so far (includes BULL that was sent here directly)
    uint256 public totalEthSpent; // ETH spent on buybacks so far
    uint256 public lastBurn;
    uint256 public lastRate; // v5: reference BULL per ETH (1e18 scale): moving average of keeper burns, measured from the swap output only
    uint256 public usdgRate; // v5: reference ETH (wei) per raw USDG unit (1e18 scale): moving average of keeper USDG swaps

    event Burned(uint256 usdgIn, uint256 ethSpent, uint256 bullBurned, address indexed by);

    error NotAllowed();
    error BadInput();
    error NothingToBurn();
    error SwapFailed();

    constructor(
        address _keeper,
        address _bull,
        address _usdg,
        uint24 _v4Fee,
        int24 _v4TickSpacing,
        address _v4Hooks,
        uint24 _v3Fee
    ) {
        if (
            _keeper == address(0) || _bull == address(0) || _usdg == address(0) || _bull == _usdg
        ) revert BadInput();
        address _weth = swapRouterV3.WETH9();
        keeper = _keeper;
        bull = _bull;
        usdg = _usdg;
        weth = _weth;
        v4Fee = _v4Fee;
        v4TickSpacing = _v4TickSpacing;
        v4Hooks = _v4Hooks;
        v3Fee = _v3Fee;
        lastBurn = block.timestamp;

        // One-time approval, only to the router that swaps USDG.
        IERC20(_usdg).approve(address(swapRouterV3), type(uint256).max);
    }

    /// @dev Fees in ETH arrive here. Kept empty and cheap so the escrow's settlement can never fail on it.
    receive() external payable {}

    /// @notice Keeper only (same signature as before). Buy BULL with the fees and burn it.
    /// @param minEthFromUsdg  minimum ETH for the USDG swap (ignored if there is no USDG)
    /// @param minBullOut      minimum BULL for the ETH swap
    function burn(uint256 minEthFromUsdg, uint256 minBullOut) external {
        if (msg.sender != keeper) revert NotAllowed();
        _run(minEthFromUsdg, minBullOut, true);
    }

    /// @notice Anyone, but only after RESCUE_AFTER without a burn and only once the keeper has set the reference rates. The minimums that
    ///         the caller passes can only raise the floor, never lower it.
    function rescue(uint256 minEthFromUsdg, uint256 minBullOut) external {
        if (block.timestamp < lastBurn + RESCUE_AFTER || lastRate == 0) revert NotAllowed();
        _run(minEthFromUsdg, minBullOut, false);
    }

    function _run(uint256 minEthFromUsdg, uint256 minBullOut, bool isKeeper) private {
        uint256 usdgIn = _usdgLeg(minEthFromUsdg, isKeeper);
        uint256 ethIn = _ethLeg(minBullOut, isKeeper);

        // Burn all BULL, including BULL that was donated: it is burned, but it never counts for the reference rate.
        uint256 bal = IERC20(bull).balanceOf(address(this));
        if (bal == 0) revert NothingToBurn();
        if (!IERC20(bull).transfer(DEAD, bal)) revert SwapFailed();

        totalBurned += bal;
        totalEthSpent += ethIn;
        lastBurn = block.timestamp;
        emit Burned(usdgIn, ethIn, bal, msg.sender);
    }

    /// @dev USDG -> ETH. Dust stays for the next burn. The rescue path only swaps USDG once the keeper has set a USDG reference rate.
    ///      Returns the USDG amount that was swapped.
    function _usdgLeg(uint256 minEth, bool isKeeper) private returns (uint256 usdgIn) {
        usdgIn = IERC20(usdg).balanceOf(address(this));
        if (usdgIn < MIN_USDG_SWAP || (!isKeeper && usdgRate == 0)) return 0;
        if (!isKeeper) {
            uint256 floorEth = (((usdgIn * usdgRate) / 1e18) * (10_000 - RESCUE_SLIPPAGE_BPS)) / 10_000;
            if (minEth < floorEth) minEth = floorEth;
            if (minEth == 0) minEth = 1;
        }
        uint256 ethOut = _usdgToEth(usdgIn, minEth);
        if (isKeeper && ethOut > 0) usdgRate = _ema(usdgRate, (ethOut * 1e18) / usdgIn);
    }

    /// @dev ETH -> BULL. The rate is measured from the BULL balance delta of the swap, never from the whole balance. Returns the ETH spent.
    function _ethLeg(uint256 minBull, bool isKeeper) private returns (uint256 ethIn) {
        ethIn = address(this).balance;
        if (ethIn == 0) return 0;
        if (!isKeeper) {
            uint256 floorBull = (((ethIn * lastRate) / 1e18) * (10_000 - RESCUE_SLIPPAGE_BPS)) / 10_000;
            if (minBull < floorBull) minBull = floorBull;
            if (minBull == 0) minBull = 1;
        }
        uint256 balBefore = IERC20(bull).balanceOf(address(this));
        _ethToBull(ethIn, minBull);
        uint256 got = IERC20(bull).balanceOf(address(this)) - balBefore;
        if (isKeeper && ethIn >= MIN_RATE_ETH && got > 0) lastRate = _ema(lastRate, (got * 1e18) / ethIn);
    }

    /// @dev First sample is taken as is, afterwards 3/4 old + 1/4 new: one odd keeper burn moves the reference by at most a quarter.
    function _ema(uint256 old, uint256 sample) private pure returns (uint256) {
        if (old == 0) return sample;
        return (old * 3 + sample) / 4;
    }

    /// @dev Returns the WETH received from the swap (the router's return value). All WETH held here is then unwrapped to ETH.
    function _usdgToEth(uint256 usdgIn, uint256 minOut) private returns (uint256 ethOut) {
        ethOut = swapRouterV3.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: usdg,
                tokenOut: weth,
                fee: v3Fee,
                recipient: address(this),
                amountIn: usdgIn,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        );
        IWETH(weth).withdraw(IWETH(weth).balanceOf(address(this)));
    }

    function _ethToBull(uint256 amountIn, uint256 minOut) private {
        if (amountIn > type(uint128).max || minOut > type(uint128).max) revert BadInput();
        // The BULL/ETH pool: native ETH is currency0 (address 0), BULL is currency1.
        PoolKey memory key = PoolKey({currency0: address(0), currency1: bull, fee: v4Fee, tickSpacing: v4TickSpacing, hooks: v4Hooks});

        bytes memory actions = abi.encodePacked(SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL);
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(
            ExactInputSingleParams({
                poolKey: key,
                zeroForOne: true,
                amountIn: uint128(amountIn),
                amountOutMinimum: uint128(minOut),
                hookData: ""
            })
        );
        params[1] = abi.encode(address(0), amountIn); // SETTLE_ALL: pay ETH
        params[2] = abi.encode(bull, minOut); // TAKE_ALL: receive BULL here

        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(actions, params);

        universalRouter.execute{value: amountIn}(abi.encodePacked(V4_SWAP), inputs, block.timestamp + 300);
    }
}
