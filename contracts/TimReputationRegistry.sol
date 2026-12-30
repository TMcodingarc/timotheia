// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title TimReputationRegistry
/// @notice Stores Merkle ROOTS of off-chain, versioned reputation snapshots. It holds no scores, computes nothing and has no say in any deal.
///         Scoring is off-chain and reproducible from public settlement data (rulebook id, e.g. keccak256("tim-rep-1"), points at the published spec).
///         Per epoch and rulebook one anchor is posted by the anchorer (a Safe with at least two signers in production): three roots
///         (score facts, wallet links, evaluator bonds) plus a URI of the full snapshot. Anchors are write-once. A bad anchor cannot be deleted;
///         anyone can record a challenge (a recomputed root with an evidence URI) and the anchorer supersedes it with a later epoch.
///         Merkle format (identical in lib/timrep.ts): leaf = keccak256(0x00 || agentId || factsHash), node = keccak256(0x01 || min(a,b) || max(a,b)),
///         an odd node at the end of a level is promoted unchanged. agentId is bytes32 (the identity layer's agent id, or a wallet padded to 32 bytes).
///         The registry never outputs or implies a money limit: a score is a fact summary and consumers decide what to do with it.
contract TimReputationRegistry {
    struct Rulebook { bytes32 specHash; string uri; uint64 registeredAt; }
    struct Anchor { bytes32 scoreRoot; bytes32 linksRoot; bytes32 bondsRoot; uint32 leafCount; uint64 postedAt; string uri; }

    uint256 public constant MAX_PROOF = 64;

    address public owner;
    address public pendingOwner;
    address public anchorer;

    mapping(bytes32 => Rulebook) private _rulebooks;
    mapping(bytes32 => mapping(uint64 => Anchor)) private _anchors;
    mapping(bytes32 => uint64) public latestEpoch;
    mapping(bytes32 => mapping(uint64 => uint32)) public challengeCount;

    event OwnershipTransferStarted(address indexed from, address indexed to);
    event OwnershipTransferred(address indexed from, address indexed to);
    event AnchorerSet(address indexed anchorer);
    event RulebookRegistered(bytes32 indexed rulebook, bytes32 specHash, string uri);
    event ScoreAnchored(bytes32 indexed rulebook, uint64 indexed epoch, bytes32 scoreRoot, bytes32 linksRoot, bytes32 bondsRoot, uint32 leafCount, string uri);
    event AnchorChallenged(bytes32 indexed rulebook, uint64 indexed epoch, address indexed challenger, bytes32 claimedScoreRoot, string evidenceUri);

    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }

    constructor(address owner_, address anchorer_) {
        require(owner_ != address(0) && anchorer_ != address(0), "zero address");
        owner = owner_;
        anchorer = anchorer_;
        emit OwnershipTransferred(address(0), owner_);
        emit AnchorerSet(anchorer_);
    }

    // ------------------------------------------------------------------ admin (owner = a Safe behind a timelock in production)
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

    function setAnchorer(address a) external onlyOwner {
        require(a != address(0), "zero address");
        anchorer = a;
        emit AnchorerSet(a);
    }

    /// @notice Registers a scoring rulebook version. Write-once: a rulebook can never be edited, only superseded by a new id.
    function registerRulebook(bytes32 id, bytes32 specHash, string calldata uri) external onlyOwner {
        require(id != bytes32(0) && specHash != bytes32(0), "empty");
        require(_rulebooks[id].registeredAt == 0, "rulebook exists");
        _rulebooks[id] = Rulebook(specHash, uri, uint64(block.timestamp));
        emit RulebookRegistered(id, specHash, uri);
    }

    // ------------------------------------------------------------------ anchors
    /// @notice Posts the roots of one epoch. Epochs are consecutive per rulebook (1, 2, 3, ...): epoch must equal latestEpoch + 1. Write-once.
    function postAnchor(bytes32 rulebook, uint64 epoch, bytes32 scoreRoot, bytes32 linksRoot, bytes32 bondsRoot, uint32 leafCount, string calldata uri) external {
        require(msg.sender == anchorer, "not anchorer");
        require(_rulebooks[rulebook].registeredAt != 0, "unknown rulebook");
        require(epoch == latestEpoch[rulebook] + 1, "epoch not next"); // gapless: a wrong key cannot jump the counter and freeze the rulebook
        require(scoreRoot != bytes32(0), "empty root");
        _anchors[rulebook][epoch] = Anchor(scoreRoot, linksRoot, bondsRoot, leafCount, uint64(block.timestamp), uri);
        latestEpoch[rulebook] = epoch;
        emit ScoreAnchored(rulebook, epoch, scoreRoot, linksRoot, bondsRoot, leafCount, uri);
    }

    /// @notice Anyone may record that they recomputed a different score root from the public data. Nothing is adjudicated on chain: the count and the event are the signal. Challenges are free, so the count is NOT a verdict and consumers must not act on it; they recompute the root.
    function challenge(bytes32 rulebook, uint64 epoch, bytes32 claimedScoreRoot, string calldata evidenceUri) external {
        Anchor storage a = _anchors[rulebook][epoch];
        require(a.postedAt != 0, "no anchor");
        require(claimedScoreRoot != a.scoreRoot, "same root");
        unchecked { challengeCount[rulebook][epoch] += 1; }
        emit AnchorChallenged(rulebook, epoch, msg.sender, claimedScoreRoot, evidenceUri);
    }

    // ------------------------------------------------------------------ reads
    function rulebookOf(bytes32 id) external view returns (Rulebook memory) { return _rulebooks[id]; }
    function anchorOf(bytes32 rulebook, uint64 epoch) external view returns (Anchor memory) { return _anchors[rulebook][epoch]; }

    /// @notice true when the latest anchor of the rulebook was posted at most `maxAge` seconds ago. Anchors expire for consumers; they are never deleted.
    function isFresh(bytes32 rulebook, uint256 maxAge) external view returns (bool) {
        uint64 e = latestEpoch[rulebook];
        return e != 0 && block.timestamp - _anchors[rulebook][e].postedAt <= maxAge;
    }

    function leafOf(bytes32 agentId, bytes32 factsHash) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(bytes1(0x00), agentId, factsHash));
    }

    function verifyScore(bytes32 rulebook, uint64 epoch, bytes32 agentId, bytes32 factsHash, bytes32[] calldata proof) external view returns (bool) {
        return _verify(_anchors[rulebook][epoch].scoreRoot, leafOf(agentId, factsHash), proof);
    }

    function verifyLinks(bytes32 rulebook, uint64 epoch, bytes32 agentId, bytes32 linksHash, bytes32[] calldata proof) external view returns (bool) {
        return _verify(_anchors[rulebook][epoch].linksRoot, leafOf(agentId, linksHash), proof);
    }

    function verifyBonds(bytes32 rulebook, uint64 epoch, bytes32 agentId, bytes32 bondsHash, bytes32[] calldata proof) external view returns (bool) {
        return _verify(_anchors[rulebook][epoch].bondsRoot, leafOf(agentId, bondsHash), proof);
    }

    function _verify(bytes32 root, bytes32 leaf, bytes32[] calldata proof) internal pure returns (bool) {
        if (root == bytes32(0) || proof.length > MAX_PROOF) return false;
        bytes32 h = leaf;
        for (uint256 i = 0; i < proof.length; i++) {
            bytes32 p = proof[i];
            h = h <= p ? keccak256(abi.encodePacked(bytes1(0x01), h, p)) : keccak256(abi.encodePacked(bytes1(0x01), p, h));
        }
        return h == root;
    }
}
