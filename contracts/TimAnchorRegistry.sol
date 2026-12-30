// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title TimAnchorRegistry
/// @notice Anchors Merkle roots of receipt batches. A receipt is the EIP-712 settlement receipt digest of a closed agreement; the leaf of the tree is
///         keccak256(0x00 || digest) and an inner node is keccak256(0x01 || min(left,right) || max(left,right)) (sorted pairs, an odd node is carried up unchanged).
///         - Only addresses the owner admitted as anchorers can anchor. An anchor is written once per (anchorer, schema, epoch): a root can never be overwritten.
///         - Epochs are consecutive per (anchorer, schema): the first is 1 and epoch must equal lastEpoch + 1 (same rule as the reputation registry). Migration: an
///           anchorer that used a higher or sparse epoch scheme elsewhere continues from lastEpoch on this registry (readable), it cannot start at 0 or skip.
///         - Schemas are EAS-compatible: uid = keccak256(abi.encodePacked(schema, resolver = address(0), revocable = false)), the same uid the EAS SchemaRegistry computes.
///         - The registry stores roots and counts only. It never counts, creates or implies a deal: deal numbers come from the settlement contracts.
///         No upgrade path, no funds. The owner changes in two steps.
contract TimAnchorRegistry {
    struct Anchor {
        bytes32 root;
        uint64 count;
        uint64 anchoredAt;
    }

    address public owner;
    address public pendingOwner;
    mapping(address => bool) public isAnchorer;
    mapping(bytes32 => string) public schemaOf;
    mapping(address => mapping(bytes32 => mapping(uint64 => Anchor))) private _anchors;
    mapping(address => mapping(bytes32 => uint64)) private _lastEpoch;

    event OwnershipTransferStarted(address indexed owner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);
    event AnchorerSet(address indexed anchorer, bool allowed);
    event SchemaRegistered(bytes32 indexed uid, string schema);
    event RootAnchored(address indexed anchorer, bytes32 indexed schema, uint64 indexed epoch, bytes32 root, uint64 count, string uri);

    error NotOwner();
    error NotAnchorer();
    error UnknownSchema();
    error SchemaExists();
    error AlreadyAnchored();
    error EmptyRoot();
    error EmptyBatch();
    error EpochNotNext();
    error ZeroAddress();

    constructor(address initialOwner) {
        if (initialOwner == address(0)) revert ZeroAddress();
        owner = initialOwner;
        emit OwnershipTransferred(address(0), initialOwner);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    function setAnchorer(address anchorer, bool allowed) external onlyOwner {
        if (anchorer == address(0)) revert ZeroAddress();
        isAnchorer[anchorer] = allowed;
        emit AnchorerSet(anchorer, allowed);
    }

    function schemaUid(string memory schema) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(schema, address(0), false));
    }

    function registerSchema(string calldata schema) external onlyOwner returns (bytes32 uid) {
        uid = schemaUid(schema);
        if (bytes(schemaOf[uid]).length != 0) revert SchemaExists();
        schemaOf[uid] = schema;
        emit SchemaRegistered(uid, schema);
    }

    function anchor(bytes32 schema, uint64 epoch, bytes32 root, uint64 count, string calldata uri) external {
        if (!isAnchorer[msg.sender]) revert NotAnchorer();
        if (bytes(schemaOf[schema]).length == 0) revert UnknownSchema();
        if (root == bytes32(0)) revert EmptyRoot();
        if (count == 0) revert EmptyBatch();
        Anchor storage a = _anchors[msg.sender][schema][epoch];
        if (a.root != bytes32(0)) revert AlreadyAnchored();
        if (epoch != _lastEpoch[msg.sender][schema] + 1) revert EpochNotNext(); // gapless 1, 2, 3 ...: a typo or a wrong key cannot jump the counter
        a.root = root;
        a.count = count;
        a.anchoredAt = uint64(block.timestamp);
        _lastEpoch[msg.sender][schema] = epoch;
        emit RootAnchored(msg.sender, schema, epoch, root, count, uri);
    }

    function anchorOf(address anchorer, bytes32 schema, uint64 epoch) external view returns (bytes32 root, uint64 count, uint64 anchoredAt) {
        Anchor storage a = _anchors[anchorer][schema][epoch];
        return (a.root, a.count, a.anchoredAt);
    }

    /// @notice The highest epoch this anchorer ever wrote for this schema (0 = none). The off-chain sealer continues from here, so a lost counter cannot strand it.
    function lastEpoch(address anchorer, bytes32 schema) external view returns (uint64) {
        return _lastEpoch[anchorer][schema];
    }

    function leafHash(bytes32 receiptDigest) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(bytes1(0x00), receiptDigest));
    }

    /// @notice True when `receiptDigest` is a leaf of the root anchored for (anchorer, schema, epoch).
    function verifyInclusion(address anchorer, bytes32 schema, uint64 epoch, bytes32 receiptDigest, bytes32[] calldata proof) external view returns (bool) {
        bytes32 root = _anchors[anchorer][schema][epoch].root;
        if (root == bytes32(0)) return false;
        return processProof(leafHash(receiptDigest), proof) == root;
    }

    function processProof(bytes32 leaf, bytes32[] calldata proof) public pure returns (bytes32 h) {
        h = leaf;
        for (uint256 i = 0; i < proof.length; i++) {
            bytes32 p = proof[i];
            h = h < p ? keccak256(abi.encodePacked(bytes1(0x01), h, p)) : keccak256(abi.encodePacked(bytes1(0x01), p, h));
        }
    }
}
