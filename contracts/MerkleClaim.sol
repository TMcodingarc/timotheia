// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20 { function transfer(address to, uint256 amount) external returns (bool); function balanceOf(address a) external view returns (uint256); }

/// Airdrop claim for the token migration. One Merkle root (leaf = keccak256(abi.encodePacked(account, amount))), built by scripts/snapshot.
/// Each account claims once; `immediateBps` of the amount is paid at once, the rest vests linearly over `vestDuration` from ONE global `vestStart` (mainnet time), the same for everyone:
/// claiming late never delays anything, whatever part has vested by the claim time is paid in the same transaction. Claims open at `vestStart`.
/// `vestStart` is given to the constructor, or set exactly once by the owner (`setVestStart`) while it is still 0. It can never change afterwards, is never in the past
/// and always leaves claimDeadline >= vestStart + vestDuration + CLAIM_GRACE (30 days), so the owner cannot shrink the claim window and sweep the pool.
/// The contract is generic (immediateBps <= 10000, vestDuration > 0); the $TIM deployment pins immediateBps = 0 and vestDuration = 7776000 (90 days) in the deploy scripts.
/// The vault must hold every unclaimed allocation plus every outstanding vesting amount (`claimTotal` is the exact sum of the Merkle list): a claim reverts with "underfunded" otherwise,
/// so the last claimers can never be left short. `fundedExactly()` is true when the balance equals exactly what is still owed.
/// After `claimDeadline` the owner can send everything that was never claimed to `sweepTo` (burn or locked address); vesting amounts of accounts that did claim stay untouched.
/// Anyone may call claim/release for an account: tokens always go to that account.
contract MerkleClaim {
    IERC20 public immutable token;
    bytes32 public immutable root;
    uint64 public immutable claimDeadline;
    uint16 public immutable immediateBps; // 0..10000
    uint64 public immutable vestDuration; // seconds, > 0
    address public immutable sweepTo;
    uint256 public immutable claimTotal; // exact sum of all leaves of the Merkle list
    address public owner;
    /// Every claimer has at least this long after the vesting has ended to claim (claimDeadline >= vestStart + vestDuration + CLAIM_GRACE).
    uint64 public constant CLAIM_GRACE = 30 days;
    uint64 public vestStart; // global vesting start (mainnet), 0 = not set yet; write-once
    uint256 public claimedTotal; // sum of the amounts of all accounts that claimed

    struct Vest { uint128 total; uint128 released; uint64 start; }
    mapping(address => Vest) public vests;
    mapping(address => bool) public claimed;
    uint256 public vestingOutstanding; // vesting amount of claimed accounts that is not released yet

    event Claimed(address indexed account, uint256 amount, uint256 immediate);
    event Released(address indexed account, uint256 amount);
    event Swept(address indexed to, uint256 amount);
    event VestStartSet(uint64 vestStart);

    /// @param _vestStart global vesting start (unix seconds), or 0 to set it later once with setVestStart.
    /// @param _claimTotal exact total of the Merkle list (810931778638040271295836637 wei for the 2026-12-10 snapshot).
    constructor(address _token, bytes32 _root, uint64 _claimDeadline, uint16 _immediateBps, uint64 _vestDuration, address _sweepTo, uint256 _claimTotal, uint64 _vestStart) {
        require(_token != address(0) && _sweepTo != address(0), "zero address");
        require(_immediateBps <= 10000, "bps");
        require(_vestDuration > 0, "vestDuration");
        require(uint256(_claimDeadline) >= block.timestamp + uint256(_vestDuration) + CLAIM_GRACE, "deadline"); // vestStart can never be earlier than now
        require(_claimTotal > 0, "claimTotal");
        token = IERC20(_token); root = _root; claimDeadline = _claimDeadline; immediateBps = _immediateBps; vestDuration = _vestDuration; sweepTo = _sweepTo; owner = msg.sender;
        claimTotal = _claimTotal;
        if (_vestStart != 0) { _checkStart(_vestStart, _claimDeadline, _vestDuration); vestStart = _vestStart; emit VestStartSet(_vestStart); }
    }

    /// Owner, once: fixes the global vesting start (mainnet time). Only while it is still 0 and only before the claim deadline.
    function setVestStart(uint64 start) external {
        require(msg.sender == owner, "owner");
        require(vestStart == 0, "already set");
        _checkStart(start, claimDeadline, vestDuration);
        vestStart = start;
        emit VestStartSet(start);
    }

    /// The vesting start is never in the past (that would void the vesting) and leaves every claimer at least vestDuration + CLAIM_GRACE before the claim deadline.
    function _checkStart(uint64 start, uint64 deadline, uint64 duration) private view {
        require(start >= block.timestamp, "vestStart");
        require(uint256(deadline) >= uint256(start) + uint256(duration) + CLAIM_GRACE, "claim window");
    }

    /// What the vault must hold: every allocation not claimed yet plus every vesting amount not released yet.
    function owed() public view returns (uint256) { return (claimTotal - claimedTotal) + vestingOutstanding; }
    /// True when the vault holds exactly what is still owed (the state after funding it with the exact claimTotal).
    function fundedExactly() external view returns (bool) { return token.balanceOf(address(this)) == owed(); }

    function claim(address account, uint256 amount, bytes32[] calldata proof) external {
        require(block.timestamp <= claimDeadline, "closed");
        require(vestStart != 0 && block.timestamp >= vestStart, "not started");
        require(!claimed[account], "already claimed");
        require(amount > 0 && amount <= type(uint128).max, "amount");
        require(claimedTotal + amount <= claimTotal, "over claimTotal");
        require(token.balanceOf(address(this)) >= owed(), "underfunded");
        bytes32 h = keccak256(abi.encodePacked(account, amount));
        for (uint256 i = 0; i < proof.length; i++) {
            bytes32 p = proof[i];
            h = h <= p ? keccak256(abi.encodePacked(h, p)) : keccak256(abi.encodePacked(p, h));
        }
        require(h == root, "bad proof");
        claimed[account] = true;
        claimedTotal += amount;
        uint256 now_ = (amount * immediateBps) / 10000;
        uint256 later = amount - now_;
        if (later > 0) { vests[account] = Vest(uint128(later), 0, vestStart); vestingOutstanding += later; }
        uint256 vestedNow = releasable(account); // claiming late: what has vested since vestStart is paid at once
        if (vestedNow > 0) { vests[account].released += uint128(vestedNow); vestingOutstanding -= vestedNow; }
        if (now_ + vestedNow > 0) _send(account, now_ + vestedNow);
        emit Claimed(account, amount, now_ + vestedNow);
    }

    function releasable(address account) public view returns (uint256) {
        Vest memory v = vests[account];
        if (v.total == 0) return 0;
        if (block.timestamp <= v.start) return 0;
        uint256 elapsed = block.timestamp - v.start;
        uint256 vested = elapsed >= vestDuration ? v.total : (uint256(v.total) * elapsed) / vestDuration;
        return vested - v.released;
    }

    function release(address account) external {
        uint256 amt = releasable(account);
        require(amt > 0, "nothing");
        vests[account].released += uint128(amt);
        vestingOutstanding -= amt;
        _send(account, amt);
        emit Released(account, amt);
    }

    /// After the deadline: everything not owed to a claimed account goes to sweepTo.
    function sweep() external {
        require(msg.sender == owner, "owner");
        require(block.timestamp > claimDeadline, "open");
        uint256 bal = token.balanceOf(address(this));
        require(bal > vestingOutstanding, "nothing");
        uint256 amt = bal - vestingOutstanding;
        _send(sweepTo, amt);
        emit Swept(sweepTo, amt);
    }

    function _send(address to, uint256 amount) private {
        (bool ok, bytes memory ret) = address(token).call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "transfer failed");
    }
}
