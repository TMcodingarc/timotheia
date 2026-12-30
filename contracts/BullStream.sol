// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

/// @title BullStream
/// @notice Pay per second. The payer locks ETH or an ERC-20; the payee's share unlocks linearly from `start` to `end`.
///         - The payee (or anyone for them) can withdraw what has vested at any time; it always goes to the payee.
///         - The payer can cancel at any time: the payee gets what has vested, the payer gets the unvested rest back.
///         - An optional arbiter can pause and resume the stream (the clock stops, nothing vests while paused). The arbiter can
///           never move funds. The payer can still cancel while paused, so a pause can never lock the payer's money.
///         - A payee that cannot receive (rejecting contract, blocklisted token holder) is credited and calls claim() instead,
///           so a bad payee can never lock the payer's refund.
///         The fee is paid in ETH at creation and goes to the treasury (the BullBurner: it buys BULL and burns it).
///         Every fee quote is single-use and binds payer, payee, arbiter, asset, amount, schedule and expiry.
///         v5: payouts never revert on a malformed ERC-20 return value (the return data is never abi.decoded as a bool; the balance change decides) and a token that
///         reports success without moving the tokens is credited to owed[asset][account] instead of being counted as paid.
///         No owner, no admin, no upgrade path.
contract BullStream {
    enum Status { None, Open, Cancelled, Done }

    struct Stream {
        address payer;
        address payee;
        address arbiter;   // address(0) = nobody can pause
        address asset;     // address(0) = ETH
        uint256 deposit;
        uint256 withdrawn;
        uint64 start;
        uint64 end;
        uint64 pausedAt;   // 0 = running
        Status status;
    }

    struct Params {
        address payee;
        address arbiter;
        address asset;
        uint256 amount;
        uint64 start;        // 0 = now, otherwise not in the past
        uint64 durationSecs; // 1 second .. 10 years
    }

    struct Quote {
        uint256 feeWei;
        uint64 expiry;
        bytes sig;
    }

    /// @dev Fee cap in native units. Arc's native coin is USDC with 18 decimals (1 unit = $1), so the cap there is 500 USDC-units instead of 0.5 ETH.
    uint256 public immutable MAX_FEE;
    uint64 public constant MAX_DURATION = 3650 days;

    address public immutable treasury;
    address public immutable feeSigner;

    uint256 public nextId = 1;
    mapping(uint256 => Stream) private _s;
    mapping(bytes32 => bool) public usedQuote;
    mapping(address => mapping(address => uint256)) public owed; // asset => account => amount that could not be sent directly

    event StreamCreated(uint256 indexed id, address indexed payer, address indexed payee, address arbiter, address asset, uint256 amount, uint64 start, uint64 end);
    event Withdrawn(uint256 indexed id, address indexed payee, uint256 amount);
    event Cancelled(uint256 indexed id, uint256 toPayee, uint256 toPayer);
    event Paused(uint256 indexed id, uint64 at);
    event Resumed(uint256 indexed id, uint64 shift);
    event PayeeChanged(uint256 indexed id, address indexed from, address indexed to);
    event Credited(address indexed asset, address indexed to, uint256 amount);
    event Claimed(address indexed asset, address indexed to, uint256 amount);

    error BadInput();
    error BadQuote();
    error TransferFailed();
    error WrongAmount();
    error NotAllowed();
    error NotOpen();
    error Nothing();
    error Reentrant();

    uint256 private _lock = 1;
    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address _treasury, address _feeSigner) {
        if (_treasury == address(0) || _feeSigner == address(0)) revert BadInput();
        treasury = _treasury;
        feeSigner = _feeSigner;
        MAX_FEE = block.chainid == 5042 ? 500 ether : 0.5 ether;
    }

    function stream(uint256 id) external view returns (Stream memory) {
        return _s[id];
    }

    /// @notice Creates the stream and locks the funds. ETH: send amount + fee. ERC-20: approve first, send only the fee.
    function createStream(Params calldata p, Quote calldata q) external payable nonReentrant returns (uint256 id) {
        if (p.payee == address(0) || p.payee == msg.sender || p.payee == address(this) || p.arbiter == p.payee || p.arbiter == msg.sender) revert BadInput();
        if (p.amount == 0 || p.durationSecs == 0 || p.durationSecs > MAX_DURATION) revert BadInput();
        if (p.start != 0 && p.start < block.timestamp) revert BadInput();
        if (q.feeWei > MAX_FEE || q.expiry < block.timestamp) revert BadQuote();
        bytes32 qh = keccak256(abi.encode(block.chainid, address(this), msg.sender, p.payee, p.arbiter, p.asset, p.amount, p.start, p.durationSecs, q.feeWei, q.expiry));
        if (usedQuote[qh] || _recover(keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", qh)), q.sig) != feeSigner) revert BadQuote();
        usedQuote[qh] = true;

        if (p.asset == address(0)) {
            if (msg.value != p.amount + q.feeWei) revert WrongAmount();
        } else {
            if (msg.value != q.feeWei) revert WrongAmount();
            _pull(p.asset, msg.sender, p.amount);
        }

        uint64 start = p.start == 0 ? uint64(block.timestamp) : p.start;
        id = nextId++;
        _s[id] = Stream({
            payer: msg.sender, payee: p.payee, arbiter: p.arbiter, asset: p.asset,
            deposit: p.amount, withdrawn: 0, start: start, end: start + p.durationSecs,
            pausedAt: 0, status: Status.Open
        });
        emit StreamCreated(id, msg.sender, p.payee, p.arbiter, p.asset, p.amount, start, start + p.durationSecs);

        if (q.feeWei > 0) {
            (bool ok, ) = treasury.call{value: q.feeWei}("");
            if (!ok) revert TransferFailed();
        }
    }

    /// @notice How much has vested so far (withdrawn or not). Frozen while paused, frozen after a cancel.
    function vested(uint256 id) public view returns (uint256) {
        Stream storage s = _s[id];
        if (s.status == Status.None) return 0;
        if (s.status == Status.Cancelled) return s.withdrawn; // settled at cancel time
        uint256 t = s.pausedAt != 0 ? s.pausedAt : block.timestamp;
        if (t <= s.start) return 0;
        if (t >= s.end) return s.deposit;
        return (s.deposit * (t - s.start)) / (s.end - s.start);
    }

    function withdrawable(uint256 id) public view returns (uint256) {
        Stream storage s = _s[id];
        if (s.status != Status.Open) return 0;
        return vested(id) - s.withdrawn;
    }

    /// @notice Pays the vested part to the payee. Anyone can call it.
    function withdraw(uint256 id) external nonReentrant returns (uint256 amount) {
        Stream storage s = _s[id];
        if (s.status != Status.Open) revert NotOpen();
        amount = vested(id) - s.withdrawn;
        if (amount == 0) revert Nothing();
        s.withdrawn += amount;
        if (s.withdrawn == s.deposit) s.status = Status.Done;
        emit Withdrawn(id, s.payee, amount);
        _pay(s.asset, s.payee, amount);
    }

    /// @notice Payer only. The payee receives everything vested so far, the payer receives the rest.
    function cancel(uint256 id) external nonReentrant {
        Stream storage s = _s[id];
        if (s.status != Status.Open) revert NotOpen();
        if (msg.sender != s.payer) revert NotAllowed();
        uint256 v = vested(id);
        uint256 toPayee = v - s.withdrawn;
        uint256 toPayer = s.deposit - v;
        s.withdrawn = v;
        s.status = Status.Cancelled;
        emit Cancelled(id, toPayee, toPayer);
        if (toPayee > 0) _pay(s.asset, s.payee, toPayee);
        if (toPayer > 0) _pay(s.asset, s.payer, toPayer);
    }

    /// @notice Arbiter only. Stops the clock. Vested funds stay withdrawable, nothing new vests until resume().
    function pause(uint256 id) external {
        Stream storage s = _s[id];
        if (s.status != Status.Open) revert NotOpen();
        if (msg.sender != s.arbiter || s.arbiter == address(0)) revert NotAllowed();
        if (s.pausedAt != 0 || block.timestamp >= s.end) revert BadInput();
        s.pausedAt = uint64(block.timestamp);
        emit Paused(id, s.pausedAt);
    }

    /// @notice Arbiter only. Restarts the clock; the schedule is pushed back by the time spent paused after the start.
    function resume(uint256 id) external {
        Stream storage s = _s[id];
        if (s.status != Status.Open) revert NotOpen();
        if (msg.sender != s.arbiter || s.arbiter == address(0)) revert NotAllowed();
        if (s.pausedAt == 0) revert BadInput();
        uint64 from = s.pausedAt > s.start ? s.pausedAt : s.start;
        uint64 shift = block.timestamp > from ? uint64(block.timestamp) - from : 0;
        s.start += shift;
        s.end += shift;
        s.pausedAt = 0;
        emit Resumed(id, shift);
    }

    /// @notice The payee can hand the right to future unlocks to another wallet.
    function transferPayee(uint256 id, address to) external {
        Stream storage s = _s[id];
        if (s.status != Status.Open) revert NotOpen();
        if (msg.sender != s.payee) revert NotAllowed();
        if (to == address(0) || to == s.payer || to == s.arbiter || to == address(this)) revert BadInput();
        emit PayeeChanged(id, s.payee, to);
        s.payee = to;
    }

    /// @notice Collect an amount that could not be sent to you directly (rejecting contract, token transfer failure).
    function claimTo(address asset, address to) external nonReentrant {
        if (to == address(0)) revert BadInput();
        _claim(asset, to);
    }

    function claim(address asset) external nonReentrant {
        _claim(asset, msg.sender);
    }

    function _claim(address asset, address to) private {
        uint256 a = owed[asset][msg.sender];
        if (a == 0) revert Nothing();
        owed[asset][msg.sender] = 0;
        if (!_trySend(asset, to, a)) revert TransferFailed(); // the revert restores the credit
        emit Claimed(asset, to, a);
    }

    /// @dev Direct payout; if the receiver cannot take it, it is credited instead so a payout can never block the other party.
    function _pay(address asset, address to, uint256 amount) private {
        if (!_trySend(asset, to, amount)) {
            owed[asset][to] += amount;
            emit Credited(asset, to, amount);
        }
    }

    /// @dev v5. ETH: plain call. ERC-20: the call must succeed, a return value of 32 bytes or more must start with a 1 word (a shorter or malformed one is not decoded, so it cannot revert),
    ///      and this contract's balance must drop by at least `amount`. Never reverts.
    function _trySend(address token, address to, uint256 amount) private returns (bool) {
        if (token == address(0)) {
            return _ethSend(to, amount);
        }
        (bool b0, uint256 bal0) = _bal(token);
        if (!b0) return false;
        (bool ok2, bytes memory ret) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        if (!_retOk(ok2, ret)) return false;
        (bool b1, uint256 bal1) = _bal(token);
        return b1 && bal0 >= bal1 && bal0 - bal1 >= amount;
    }

    /// @dev Native send that copies no return data (out size 0), so a receiver that returns a huge blob cannot make the caller run out of gas after the call. Forwards all remaining gas like a plain call; a failure is reported as false.
    function _ethSend(address to, uint256 amount) private returns (bool ok) {
        assembly {
            ok := call(gas(), to, amount, 0, 0, 0, 0)
        }
    }

    function _retOk(bool ok, bytes memory ret) private pure returns (bool) {
        if (!ok) return false;
        if (ret.length < 32) return true; // empty (USDT style) or malformed: the balance check of the caller decides
        return abi.decode(ret, (uint256)) == 1;
    }

    function _bal(address token) private view returns (bool, uint256) {
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSelector(IERC20.balanceOf.selector, address(this)));
        if (!ok || ret.length < 32) return (false, 0);
        return (true, abi.decode(ret, (uint256)));
    }

    /// @dev Pull exactly `amount`. Fee-on-transfer / tax tokens are rejected on purpose.
    function _pull(address token, address from, uint256 amount) private {
        (bool b0, uint256 bal0) = _bal(token);
        if (!b0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(IERC20.transferFrom.selector, from, address(this), amount));
        if (!_retOk(ok, ret)) revert TransferFailed();
        (bool b1, uint256 bal1) = _bal(token);
        if (!b1 || bal1 < bal0 || bal1 - bal0 != amount) revert WrongAmount();
    }

    function _recover(bytes32 digest, bytes memory sig) private pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
        if (v < 27) v += 27;
        return ecrecover(digest, v, r, s);
    }
}
