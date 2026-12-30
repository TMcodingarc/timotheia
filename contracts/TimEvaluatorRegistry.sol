// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IBondToken {
    function balanceOf(address) external view returns (uint256);
}

/// @title TimEvaluatorRegistry
/// @notice Evaluators (deterministic arbiters) post a bond and publish signed decisions about agreements. The registry holds bonds and can slash them
///         ONLY for faults that anyone can check from signed data and block time. There is no vote, no reward and no payout to whoever reports a fault:
///         slashed bond goes to an immutable sink (a burn address). Nobody, including the owner, can take a bond out: the owner only sets the minimum bond.
///         A decision is an EIP-712 message signed by the evaluator (ECDSA wallets only). Agreements stay on their own chain: a deal is named by
///         (chainKey, settlement, dealId): chainKey = keccak256(bytes(registry chain key)), settlement = the agreement contract (EVM address left padded to 32
///         bytes, other chains: the 32 byte id the indexer publishes) and the agreement id, so two contracts of one chain with overlapping id spaces are never
///         confused and the same evaluator and the same rules serve every chain. dealKey = keccak256(abi.encode(settlement, chainKey, dealId)).
///         Slashable faults (ONE slash per evaluator and deal, whichever fault is proven first; the incident id is keccak256(evaluator, dealKey)):
///           1 DoubleSign        two signed decisions on the same deal with the same termsHash AND the same ruleId, one Release and one Object (under
///                               the same rule and terms they cannot both be right; decisions under different rules are NOT a contradiction).
///           2 MissedDeadline    the evaluator accepted the deal ON CHAIN (accept: its own transaction, or its signed Acceptance submitted by anyone) for a
///                               termsHash and ruleId with a respondBy, and did not record a decision for exactly that termsHash and ruleId on chain by then
///                               (or recorded it later). After an acceptance only the accepted decision can be recorded. While an acceptance is open the bond
///                               cannot be withdrawn: withdrawals wait until respondBy plus SLASH_GRACE of the latest acceptance. After every recorded
///                               decision the bond also stays locked for PROOF_WINDOW, so a DoubleSign proof can still reach it.
///           3 SelfContradiction a signed decision that contradicts the published rule on its own fields (R1 hash mismatch released, R1 object,
///                               R2 released without an in-time sighting, R2 objected although the sighting was in time).
///         Not covered: a wrong release by an on-chain arbiter. The registry never sees what the settlement contract does, so it cannot punish it.
///         Everything else (quality, taste, a wrong sighting time that the evaluator also signed consistently) is NOT slashable here.
contract TimEvaluatorRegistry {
    enum Outcome { Release, Object, Refuse }
    enum Kind { None, DoubleSign, MissedDeadline, SelfContradiction }

    /// @dev R1 delivery hash, R2 deadline. R3 (signed metric) needs a third signature and is outside the on-chain fault set.
    bytes32 public constant R1 = keccak256("R1_delivery_hash");
    bytes32 public constant R2 = keccak256("R2_deadline");
    bytes32 public constant R3 = keccak256("R3_signed_metric");
    bytes32 public constant DECISION_SCHEMA = keccak256("tim.evaluator.decision.v1");

    struct Decision {
        bytes32 chainKey;      // keccak256(bytes(chain registry key))
        bytes32 settlement;    // the agreement contract the deal lives in (EVM address left padded, otherwise the published 32 byte id)
        uint256 dealId;
        bytes32 termsHash;     // the agreement's termsHash
        bytes32 ruleId;        // R1, R2 or R3 (other ids are accepted and recorded, never slashed as self-contradiction)
        uint8 outcome;         // Outcome
        bytes32 evidenceHash;  // R1: sha256 of what the evaluator saw; other rules: any evidence digest
        bytes32 expectedHash;  // R1: the hash named in the terms
        uint64 observedAt;     // R2: unix time the matching delivery was first seen (0 = never)
        uint64 limit;          // R2: deadline + grace from the terms
        uint64 signedAt;       // may be ahead of block time by at most SIGN_SKEW
    }

    struct Acceptance {
        bytes32 chainKey;
        bytes32 settlement;
        uint256 dealId;
        bytes32 termsHash;     // the decision that answers this acceptance must carry exactly this termsHash
        bytes32 ruleId;        // ... and exactly this ruleId
        uint64 respondBy;      // the decision must be recorded on chain at or before this time
    }

    struct Evaluator {
        bool registered;
        uint128 bond;
        uint128 pendingWithdraw;
        uint64 withdrawAt;
        uint64 maxDealUsd;     // USD with 6 decimals, self declared and checked off-chain against the bond
        uint32 typesMask;      // bit 0 hash, 1 deadline, 2 signedMetric (later bits reserved)
        uint32 slashCount;
        uint64 lockedUntil;    // latest of respondBy + SLASH_GRACE over all accepted deals and recordedAt + PROOF_WINDOW over all recorded decisions: no withdrawal executes before this
        bytes32 profileHash;   // hash of the public profile document
    }

    bytes32 private constant EIP712_DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 public constant DECISION_TYPEHASH = keccak256("Decision(bytes32 chainKey,bytes32 settlement,uint256 dealId,bytes32 termsHash,bytes32 ruleId,uint8 outcome,bytes32 evidenceHash,bytes32 expectedHash,uint64 observedAt,uint64 limit,uint64 signedAt)");
    bytes32 public constant ACCEPTANCE_TYPEHASH = keccak256("Acceptance(bytes32 chainKey,bytes32 settlement,uint256 dealId,bytes32 termsHash,bytes32 ruleId,uint64 respondBy)");
    /// @dev A signed decision may be ahead of block time by this much (signer and L2 clocks differ).
    uint64 public constant SIGN_SKEW = 10 minutes;
    /// @dev After respondBy a missed deadline can still be proven for this long before the bond may leave.
    uint64 public constant SLASH_GRACE = 1 days;
    /// @dev After every recorded decision the bond stays slashable (cannot be withdrawn) for this long, so a DoubleSign proof can still reach it.
    uint64 public constant PROOF_WINDOW = 30 days;
    /// @dev An acceptance can lock the bond for at most this long from now (respondBy bound).
    uint64 public constant MAX_RESPOND = 90 days;
    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    IBondToken public immutable bondToken;
    address public immutable slashSink;
    uint64 public immutable withdrawDelay;
    uint16 public immutable slashBps;

    address public owner;
    address public pendingOwner;

    /// @dev Bond sizing parameters. The USD floor and the haircut are DOCUMENTED parameters: the contract cannot price a token, so the owner publishes the
    ///      resulting minimum in token units. floorUsd6 and haircutBps are stored only so the sizing is public and recomputable.
    uint256 public minBond;
    uint64 public bondFloorUsd6;
    uint16 public bondHaircutBps;

    mapping(address => Evaluator) private _ev;
    /// @dev evaluator => dealKey => block time of the recorded decision (0 = none)
    mapping(address => mapping(bytes32 => uint64)) public recordedAt;
    /// @dev evaluator => dealKey => respondBy of the on-chain acceptance (0 = none)
    mapping(address => mapping(bytes32 => uint64)) public acceptedBy;
    /// @dev evaluator => dealKey => termsHash / ruleId of the on-chain acceptance
    mapping(address => mapping(bytes32 => bytes32)) private acceptedTerms; // no getter (contract size): read them from the Accepted event
    mapping(address => mapping(bytes32 => bytes32)) private acceptedRule;
    /// @dev incident id = keccak256(abi.encode(evaluator, dealKey)): one slash per evaluator and deal
    mapping(bytes32 => bool) public faultDone;

    event OwnershipTransferStarted(address indexed from, address indexed to);
    event OwnershipTransferred(address indexed from, address indexed to);
    event BondParamsSet(uint64 floorUsd6, uint16 haircutBps, uint256 minBond);
    event EvaluatorRegistered(address indexed evaluator, uint256 bond, uint32 typesMask, uint64 maxDealUsd, bytes32 profileHash);
    event ProfileUpdated(address indexed evaluator, uint32 typesMask, uint64 maxDealUsd, bytes32 profileHash);
    event BondAdded(address indexed evaluator, uint256 amount, uint256 bond);
    event WithdrawRequested(address indexed evaluator, uint256 amount, uint64 availableAt);
    event WithdrawCancelled(address indexed evaluator);
    event BondWithdrawn(address indexed evaluator, uint256 amount, uint256 bond);
    event Accepted(address indexed evaluator, bytes32 indexed chainKey, uint256 indexed dealId, bytes32 settlement, bytes32 termsHash, bytes32 ruleId, uint64 respondBy, uint64 lockedUntil);
    /// @dev `digest` is the EIP-712 digest of the signed decision: the leaf the anchorer puts into the epoch Merkle batch of the anchor registry.
    event DecisionRecorded(address indexed evaluator, bytes32 indexed chainKey, uint256 indexed dealId, bytes32 settlement, uint8 outcome, bytes32 ruleId, bytes32 evidenceHash, bytes32 digest, uint64 recordedAt);
    event Slashed(address indexed evaluator, uint8 indexed kind, bytes32 indexed chainKey, bytes32 settlement, uint256 dealId, uint256 amount, uint256 bondLeft);

    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }

    constructor(address owner_, address bondToken_, address slashSink_, uint64 withdrawDelay_, uint16 slashBps_, uint256 minBond_) {
        require(owner_ != address(0) && bondToken_ != address(0) && slashSink_ != address(0), "zero address");
        require(withdrawDelay_ >= 1 days, "delay too short");
        require(minBond_ > 0, "min bond");
        require(slashBps_ > 0 && slashBps_ <= 10_000, "bps");
        owner = owner_;
        bondToken = IBondToken(bondToken_);
        slashSink = slashSink_;
        withdrawDelay = withdrawDelay_;
        slashBps = slashBps_;
        minBond = minBond_;
        emit OwnershipTransferred(address(0), owner_);
        emit BondParamsSet(0, 0, minBond_);
    }

    // ------------------------------------------------------------------ admin (cannot touch bonds)
    function transferOwnership(address to) external onlyOwner {
        require(to != address(0), "zero address");
        pendingOwner = to;
        emit OwnershipTransferStarted(owner, to);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "not pending owner");
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    function setBondParams(uint64 floorUsd6, uint16 haircutBps, uint256 minBondTokens) external onlyOwner {
        require(haircutBps <= 10_000, "bps");
        require(minBondTokens > 0, "min bond");
        bondFloorUsd6 = floorUsd6;
        bondHaircutBps = haircutBps;
        minBond = minBondTokens;
        emit BondParamsSet(floorUsd6, haircutBps, minBondTokens);
    }

    // ------------------------------------------------------------------ bond lifecycle
    function register(uint256 bondAmount, uint32 typesMask, uint64 maxDealUsd, bytes32 profileHash) external {
        Evaluator storage e = _ev[msg.sender];
        require(!e.registered, "registered");
        require(bondAmount >= minBond && bondAmount > 0 && bondAmount <= type(uint128).max, "bond too small");
        require(typesMask != 0, "no types");
        e.registered = true;
        e.bond = uint128(bondAmount);
        e.typesMask = typesMask;
        e.maxDealUsd = maxDealUsd;
        e.profileHash = profileHash;
        _pull(msg.sender, bondAmount);
        emit EvaluatorRegistered(msg.sender, bondAmount, typesMask, maxDealUsd, profileHash);
    }

    function setProfile(uint32 typesMask, uint64 maxDealUsd, bytes32 profileHash) external {
        Evaluator storage e = _ev[msg.sender];
        require(e.registered, "not registered");
        require(typesMask != 0, "no types");
        e.typesMask = typesMask;
        e.maxDealUsd = maxDealUsd;
        e.profileHash = profileHash;
        emit ProfileUpdated(msg.sender, typesMask, maxDealUsd, profileHash);
    }

    function addBond(uint256 amount) external {
        Evaluator storage e = _ev[msg.sender];
        require(e.registered, "not registered");
        require(amount > 0 && uint256(e.bond) + amount <= type(uint128).max, "amount");
        e.bond += uint128(amount);
        _pull(msg.sender, amount);
        emit BondAdded(msg.sender, amount, e.bond);
    }

    /// @notice Starts the withdrawal delay for `amount`. One request at a time. The amount stays slashable until it is executed.
    function requestWithdraw(uint256 amount) external {
        Evaluator storage e = _ev[msg.sender];
        require(e.registered, "not registered");
        require(e.pendingWithdraw == 0, "request open");
        require(amount > 0 && amount <= e.bond, "amount");
        e.pendingWithdraw = uint128(amount);
        e.withdrawAt = uint64(block.timestamp) + withdrawDelay;
        emit WithdrawRequested(msg.sender, amount, e.withdrawAt);
    }

    function cancelWithdraw() external {
        Evaluator storage e = _ev[msg.sender];
        require(e.pendingWithdraw != 0, "no request");
        e.pendingWithdraw = 0;
        e.withdrawAt = 0;
        emit WithdrawCancelled(msg.sender);
    }

    function executeWithdraw() external {
        Evaluator storage e = _ev[msg.sender];
        require(e.pendingWithdraw != 0, "no request");
        require(block.timestamp >= e.withdrawAt, "delay not over");
        require(block.timestamp > e.lockedUntil, "bond locked");
        uint256 amount = e.pendingWithdraw;
        if (amount > e.bond) amount = e.bond; // a slash in the meantime lowered the bond
        e.pendingWithdraw = 0;
        e.withdrawAt = 0;
        e.bond -= uint128(amount);
        if (amount > 0) _push(msg.sender, amount);
        emit BondWithdrawn(msg.sender, amount, e.bond);
    }

    // ------------------------------------------------------------------ acceptance (locks the bond until the answer is due)
    /// @notice Commits the evaluator to record a decision for a deal by `respondBy`. Called by the evaluator itself (empty `sig`) or by anyone with the
    ///         evaluator's signed Acceptance. From now on the bond cannot be withdrawn before respondBy + SLASH_GRACE, and a missed deadline is slashable.
    ///         The first acceptance per evaluator and deal stands. The evaluator must be active (bond minus open withdrawal at least the minimum).
    function accept(Acceptance calldata a, bytes calldata sig) external {
        address who = sig.length == 0 ? msg.sender : _recover(acceptanceDigest(a), sig);
        Evaluator storage e = _ev[who];
        require(_active(e), "not active");
        require(a.respondBy > block.timestamp && a.respondBy <= block.timestamp + MAX_RESPOND, "respondBy");
        bytes32 key = dealKeyOf(a.chainKey, a.settlement, a.dealId);
        require(acceptedBy[who][key] == 0, "already accepted");
        require(recordedAt[who][key] == 0, "already recorded"); // a decision recorded before the acceptance cannot be answered again
        acceptedBy[who][key] = a.respondBy;
        acceptedTerms[who][key] = a.termsHash;
        acceptedRule[who][key] = a.ruleId;
        uint64 until = a.respondBy + SLASH_GRACE;
        if (until > e.lockedUntil) e.lockedUntil = until;
        emit Accepted(who, a.chainKey, a.dealId, a.settlement, a.termsHash, a.ruleId, a.respondBy, e.lockedUntil);
    }

    // ------------------------------------------------------------------ decisions
    /// @notice Records a signed decision. Anyone may submit it (the evaluator or a party). The first record per evaluator and deal fixes the time.
    ///         A Refuse is never recorded (it would use up the single final-decision slot while the answer may still change). The decision digest in the
    ///         DecisionRecorded event is what the anchorer puts into the epoch Merkle batch; nothing here calls another contract.
    function recordDecision(Decision calldata d, bytes calldata sig) external {
        bytes32 digest = decisionDigest(d);
        address who = _recover(digest, sig);
        Evaluator storage e = _ev[who];
        require(e.registered, "not an evaluator");
        require(d.outcome <= uint8(Outcome.Refuse), "outcome");
        require(d.outcome != uint8(Outcome.Refuse), "refuse not recorded");
        require(d.signedAt <= block.timestamp + SIGN_SKEW, "signed in the future");
        bytes32 key = dealKeyOf(d.chainKey, d.settlement, d.dealId);
        require(recordedAt[who][key] == 0, "already recorded");
        if (acceptedBy[who][key] != 0) {
            // after an on-chain acceptance only the accepted decision counts: a bogus decision can neither dodge the deadline nor block the real one
            require(d.termsHash == acceptedTerms[who][key] && d.ruleId == acceptedRule[who][key], "not the accepted decision");
        }
        recordedAt[who][key] = uint64(block.timestamp);
        uint64 until = uint64(block.timestamp) + PROOF_WINDOW; // the bond stays slashable for DoubleSign proofs
        if (until > e.lockedUntil) e.lockedUntil = until;
        emit DecisionRecorded(who, d.chainKey, d.dealId, d.settlement, d.outcome, d.ruleId, d.evidenceHash, digest, uint64(block.timestamp));
    }

    // ------------------------------------------------------------------ slashing (objective faults only)
    function slashDoubleSign(Decision calldata d1, bytes calldata s1, Decision calldata d2, bytes calldata s2) external {
        address who = _recover(decisionDigest(d1), s1);
        require(who == _recover(decisionDigest(d2), s2), "different signers");
        require(d1.chainKey == d2.chainKey && d1.settlement == d2.settlement && d1.dealId == d2.dealId, "different deals");
        require(d1.termsHash == d2.termsHash, "different terms");
        require(d1.ruleId == d2.ruleId, "different rules"); // a Release under R1 and an Object under R2 are not a contradiction
        require(d1.outcome <= 1 && d2.outcome <= 1 && d1.outcome != d2.outcome, "no conflict");
        _slash(who, Kind.DoubleSign, d1.chainKey, d1.settlement, d1.dealId);
    }

    /// @notice Slashes an evaluator that accepted a deal on chain and did not answer by respondBy. No signature needed: the acceptance is on chain.
    function slashMissedDeadline(address who, bytes32 chainKey, bytes32 settlement, uint256 dealId) external {
        bytes32 key = dealKeyOf(chainKey, settlement, dealId);
        uint64 by = acceptedBy[who][key];
        require(by != 0, "not accepted");
        require(block.timestamp > by, "not due yet");
        uint64 rec = recordedAt[who][key];
        require(rec == 0 || rec > by, "answered in time");
        _slash(who, Kind.MissedDeadline, chainKey, settlement, dealId);
    }

    function slashSelfContradiction(Decision calldata d, bytes calldata sig) external {
        address who = _recover(decisionDigest(d), sig);
        require(contradicts(d), "consistent with its rule");
        _slash(who, Kind.SelfContradiction, d.chainKey, d.settlement, d.dealId);
    }

    /// @notice true when the decision contradicts the published rule on its own signed fields.
    function contradicts(Decision calldata d) public pure returns (bool) {
        if (d.ruleId == R1) {
            if (d.outcome == uint8(Outcome.Object)) return true;                                   // R1 never objects alone
            if (d.outcome == uint8(Outcome.Release)) return d.evidenceHash != d.expectedHash;      // released on a hash that is not the named one
            return false;
        }
        if (d.ruleId == R2) {
            bool inTime = d.observedAt != 0 && d.observedAt <= d.limit;
            if (d.outcome == uint8(Outcome.Release)) return !inTime;
            if (d.outcome == uint8(Outcome.Object)) return inTime;
        }
        return false;
    }

    function _slash(address who, Kind kind, bytes32 chainKey, bytes32 settlement, uint256 dealId) internal {
        Evaluator storage e = _ev[who];
        require(e.registered, "not an evaluator");
        bytes32 id = keccak256(abi.encode(who, dealKeyOf(chainKey, settlement, dealId)));
        require(!faultDone[id], "already slashed");
        faultDone[id] = true;
        uint256 cut = (uint256(e.bond) * slashBps + 9_999) / 10_000; // rounded UP: any bond above 0 loses at least 1 wei
        require(cut > 0, "nothing to slash");
        e.bond -= uint128(cut);
        unchecked { e.slashCount += 1; }
        _push(slashSink, cut);
        emit Slashed(who, uint8(kind), chainKey, settlement, dealId, cut, e.bond);
    }

    // ------------------------------------------------------------------ reads
    function evaluatorOf(address who) external view returns (Evaluator memory) { return _ev[who]; }

    /// @notice An evaluator can be named in a deal when its bond, minus any open withdrawal request, is at least the current minimum.
    function isActive(address who) external view returns (bool) {
        return _active(_ev[who]);
    }

    /// @notice The key of a deal in every mapping: the settlement contract is part of it, so overlapping id spaces never collide.
    function dealKeyOf(bytes32 chainKey, bytes32 settlement, uint256 dealId) public pure returns (bytes32) {
        return keccak256(abi.encode(settlement, chainKey, dealId));
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(EIP712_DOMAIN, keccak256("TimEvaluatorRegistry"), keccak256("1"), block.chainid, address(this)));
    }

    function decisionDigest(Decision calldata d) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), keccak256(abi.encode(DECISION_TYPEHASH, d))));
    }

    function acceptanceDigest(Acceptance calldata a) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), keccak256(abi.encode(ACCEPTANCE_TYPEHASH, a))));
    }

    // ------------------------------------------------------------------ internals
    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address who) {
        require(sig.length == 65, "bad signature");
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        require(uint256(s) <= HALF_N && (v == 27 || v == 28), "bad signature");
        who = ecrecover(digest, v, r, s);
        require(who != address(0), "bad signature");
    }

    function _active(Evaluator storage e) internal view returns (bool) {
        if (!e.registered || e.pendingWithdraw >= e.bond) return false; // a slash can leave the bond below an open request: inactive, never a revert
        return uint256(e.bond) - uint256(e.pendingWithdraw) >= minBond;
    }

    /// @dev Token calls accept both the standard (returns true) and the no-return-value style (USDT). Fee-on-transfer and rebasing tokens are refused by balance delta.
    function _call(bytes memory data) private {
        (bool ok, bytes memory ret) = address(bondToken).call(data);
        require(ok && (ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (bool)))), "token transfer failed");
    }

    function _pull(address from, uint256 amount) internal {
        uint256 before = bondToken.balanceOf(address(this));
        _call(abi.encodeWithSelector(0x23b872dd, from, address(this), amount)); // transferFrom
        require(bondToken.balanceOf(address(this)) - before == amount, "fee on transfer");
    }

    function _push(address to, uint256 amount) internal {
        _call(abi.encodeWithSelector(0xa9059cbb, to, amount)); // transfer
    }
}
