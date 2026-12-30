// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

/// @title BullVesting
/// @notice Lock any ERC-20 with an unlock schedule (cliff, then linear or stepped). Locks cannot be revoked, shortened or
///         withdrawn early by anyone: the only thing that can move tokens is `claim`, which pays the beneficiary what has
///         unlocked. The fee is paid in ETH at creation and goes to the treasury (the BullBurner: it buys BULL and burns it).
///         v5: every fee quote works once and binds the beneficiary and the whole schedule; token return data is never abi.decoded as a
///         bool; a payout must really move the tokens.
///         No owner, no admin, no upgrade path, no pause.
contract BullVesting {
    struct Lock {
        address token;
        address beneficiary;
        address creator;
        uint256 amount;
        uint256 claimed;
        uint64 start;
        uint64 cliff;    // absolute timestamp, nothing unlocks before it
        uint64 end;      // absolute timestamp, everything is unlocked from here
        uint64 step;     // 0 = continuous linear unlock, otherwise unlocks in chunks every `step` seconds
    }

    struct Params {
        address token;
        address beneficiary;
        uint256 amount;
        uint64 start;     // unix time the schedule starts (0 = now)
        uint64 cliffSecs; // seconds after start before anything unlocks
        uint64 durationSecs; // seconds after start until fully unlocked
        uint64 stepSecs;  // 0 = continuous
    }

    struct Quote {
        uint256 feeWei;
        uint64 expiry;
        bytes sig;
    }

    /// @dev Native-coin fee ceiling (a cap, not the fee). 0.5 native unit, except Arc (chain 5042, native coin is USDC with 18 decimals) and Elysium (chain 99901, gas coin HYPE) which get 500 (a ceiling far above any realistic fee, so no lock size is refused). BullAgreement and BullStream keep 0.5 on Elysium (already deployed).
    uint256 public immutable MAX_FEE;

    address public immutable treasury;
    address public immutable feeSigner;

    uint256 public nextId = 1;
    mapping(uint256 => Lock) private _locks;
    mapping(bytes32 => bool) public usedQuote; // v5: a fee quote creates exactly one lock

    event LockCreated(uint256 indexed id, address indexed token, address indexed beneficiary, address creator, uint256 amount, uint64 start, uint64 cliff, uint64 end, uint64 step);
    event Claimed(uint256 indexed id, address indexed beneficiary, uint256 amount);
    event BeneficiaryChanged(uint256 indexed id, address indexed from, address indexed to);

    error BadInput();
    error BadQuote();
    error TransferFailed();
    error WrongAmount();
    error NotBeneficiary();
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
        MAX_FEE = (block.chainid == 5042 || block.chainid == 99901) ? 500 ether : 0.5 ether;
    }

    function locks(uint256 id) external view returns (Lock memory) {
        return _locks[id];
    }

    /// @notice Locks `p.amount` of `p.token` (the caller must have approved this contract). Pay the quoted ETH fee as msg.value.
    function createLock(Params calldata p, Quote calldata q) external payable nonReentrant returns (uint256 id) {
        if (p.token == address(0) || p.beneficiary == address(0) || p.amount == 0) revert BadInput();
        if (p.durationSecs == 0 || p.cliffSecs > p.durationSecs) revert BadInput();
        if (p.stepSecs > p.durationSecs) revert BadInput();
        if (msg.value != q.feeWei || q.feeWei > MAX_FEE || q.expiry < block.timestamp) revert BadQuote();
        (address signer, bytes32 qh) = _signer(p, q);
        if (signer != feeSigner || usedQuote[qh]) revert BadQuote();
        usedQuote[qh] = true;

        _pull(p.token, msg.sender, p.amount);

        uint64 start = p.start == 0 ? uint64(block.timestamp) : p.start;
        id = nextId++;
        _locks[id] = Lock({
            token: p.token,
            beneficiary: p.beneficiary,
            creator: msg.sender,
            amount: p.amount,
            claimed: 0,
            start: start,
            cliff: start + p.cliffSecs,
            end: start + p.durationSecs,
            step: p.stepSecs
        });
        emit LockCreated(id, p.token, p.beneficiary, msg.sender, p.amount, start, start + p.cliffSecs, start + p.durationSecs, p.stepSecs);

        if (q.feeWei > 0) {
            (bool ok, ) = treasury.call{value: q.feeWei}("");
            if (!ok) revert TransferFailed();
        }
    }

    /// @notice How much of the lock has unlocked so far (claimed or not).
    function unlocked(uint256 id) public view returns (uint256) {
        Lock storage l = _locks[id];
        if (l.amount == 0) return 0;
        if (block.timestamp < l.cliff) return 0;
        if (block.timestamp >= l.end) return l.amount;
        uint256 elapsed = block.timestamp - l.start;
        uint256 total = l.end - l.start;
        if (l.step > 0) {
            elapsed = (elapsed / l.step) * l.step;
        }
        return (l.amount * elapsed) / total;
    }

    function claimable(uint256 id) public view returns (uint256) {
        return unlocked(id) - _locks[id].claimed;
    }

    /// @notice Pays out everything that has unlocked to the beneficiary. Anyone can call it, the tokens always go to the beneficiary.
    function claim(uint256 id) external nonReentrant returns (uint256 amount) {
        Lock storage l = _locks[id];
        amount = claimable(id);
        if (amount == 0) revert BadInput();
        l.claimed += amount;
        _send(l.token, l.beneficiary, amount);
        emit Claimed(id, l.beneficiary, amount);
    }

    /// @notice The beneficiary can hand the right to future unlocks to another wallet.
    function transferBeneficiary(uint256 id, address to) external {
        Lock storage l = _locks[id];
        if (msg.sender != l.beneficiary) revert NotBeneficiary();
        if (to == address(0)) revert BadInput();
        emit BeneficiaryChanged(id, l.beneficiary, to);
        l.beneficiary = to;
    }

    /// @dev v5: Hash = keccak256(abi.encode(chainid, this, creator, keccak256(abi.encode(params)), feeWei, expiry)), signed EIP-191 over the raw hash.
    ///      `params` is the whole Params struct (token, beneficiary, amount, start, cliffSecs, durationSecs, stepSecs: seven static words).
    function _signer(Params calldata p, Quote calldata q) private view returns (address, bytes32) {
        Params memory m = p;
        bytes32 h = keccak256(abi.encode(block.chainid, address(this), msg.sender, keccak256(abi.encode(m)), q.feeWei, q.expiry));
        return (_recover(keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)), q.sig), h);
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

    /// @dev Pull exactly `amount`. Fee-on-transfer / tax tokens are rejected on purpose.
    function _pull(address token, address from, uint256 amount) private {
        (bool b0, uint256 bal0) = _bal(token);
        if (!b0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(IERC20.transferFrom.selector, from, address(this), amount));
        if (!_retOk(ok, ret)) revert TransferFailed();
        (bool b1, uint256 bal1) = _bal(token);
        if (!b1 || bal1 < bal0 || bal1 - bal0 != amount) revert WrongAmount();
    }

    /// @dev Pays the beneficiary or reverts (state is rolled back, so claim() can simply be retried or the beneficiary can transferBeneficiary).
    function _send(address token, address to, uint256 amount) private {
        (bool b0, uint256 bal0) = _bal(token);
        if (!b0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        if (!_retOk(ok, ret)) revert TransferFailed();
        (bool b1, uint256 bal1) = _bal(token);
        if (!b1 || bal0 < bal1 || bal0 - bal1 < amount) revert TransferFailed();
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
}
