// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC721Owner {
    function ownerOf(uint256 tokenId) external view returns (address);
}

/// @title TimAgentRegistry
/// @notice Agent identity for the settlement layer: one agent = a set of wallets that all signed to belong together.
///         - A link between two wallets is valid only if BOTH wallets signed the same EIP-712 message (WalletLink). Anyone may submit it.
///         - Joining an existing agent, or merging two agents, needs the signature of EVERY other member of both agents too (one compromised wallet cannot
///           fold its identity into another agent). At most MAX_WALLETS wallets per agent.
///         - A wallet leaves its agent with its own transaction (unlink). Nobody can be bound to an agent against their will.
///         - Signatures are ECDSA (EOA, low-s only) or ERC-1271 (smart accounts). Each signed message carries a per-pair nonce and a deadline, so it cannot be replayed
///           after use, after an unlink, or after the deadline. cancelPending(other) burns a pending signature of one pair.
///         - ERC-8004 compatibility is by reference: an agent can bind an ERC-8004 identity token (ERC-721) that one of its wallets owns, and publish an agent
///           registration file URI. This contract does not mint tokens and does not replace the official registry.
///         Identity is per agent, not per chain: the same wallets can be linked in a registry on every chain; readers merge them (see docs/timotheia/specs/identity-and-anchor.md).
///         No owner, no admin, no upgrade path, no funds. It holds data only and never creates or implies a deal.
contract TimAgentRegistry {
    uint256 public constant MAX_WALLETS = 8;
    bytes32 public constant LINK_TYPEHASH = keccak256("WalletLink(address walletA,address walletB,uint256 nonce,uint64 deadline)");
    bytes32 public constant URI_TYPEHASH = keccak256("AgentURI(uint256 agentId,bytes32 uriHash,uint256 nonce,uint64 deadline)");
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant NAME_HASH = keccak256("Timotheia Agent Registry");
    bytes32 private constant VERSION_HASH = keccak256("1");
    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    struct Erc8004Ref {
        address registry;
        uint256 tokenId;
    }

    uint256 public agentCount;
    mapping(address => uint256) public agentOf; // 0 = not linked
    mapping(uint256 => address[]) private _members;
    mapping(bytes32 => uint256) public pairNonce; // keccak256(abi.encode(walletA, walletB)) with walletA < walletB
    mapping(uint256 => string) public agentURI;
    mapping(uint256 => uint256) public uriNonce; // per agent, incremented on every URI change
    mapping(uint256 => Erc8004Ref) private _erc8004;

    event AgentCreated(uint256 indexed agentId);
    event WalletLinked(uint256 indexed agentId, address indexed walletA, address indexed walletB);
    event AgentMerged(uint256 indexed survivor, uint256 indexed absorbed);
    event WalletUnlinked(uint256 indexed agentId, address indexed wallet);
    event AgentDissolved(uint256 indexed agentId);
    event PendingCancelled(address indexed walletA, address indexed walletB, uint256 newNonce);
    event AgentURISet(uint256 indexed agentId, string uri);
    event Erc8004Bound(uint256 indexed agentId, address indexed registry, uint256 tokenId);

    error NotCanonical();
    error Expired();
    error AlreadyLinked();
    error BadSignature(address signer);
    error MissingApprovals();
    error TooManyWallets();
    error NotLinked();
    error NotTokenOwner();
    error SameWallet();
    error NotApprover();

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }

    /// @notice The EIP-712 digest every wallet of a link signs. walletA must be lower than walletB.
    function linkDigest(address walletA, address walletB, uint256 nonce, uint64 deadline) public view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(LINK_TYPEHASH, walletA, walletB, nonce, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    function membersOf(uint256 agentId) external view returns (address[] memory) {
        return _members[agentId];
    }

    function erc8004Of(uint256 agentId) external view returns (address registry, uint256 tokenId) {
        Erc8004Ref storage r = _erc8004[agentId];
        return (r.registry, r.tokenId);
    }

    /// @notice Link two wallets. sigs[0] is the signature of walletA, sigs[1] of walletB, then one signature per other member of both agents in the order
    ///         of requiredApprovers(walletA, walletB). Everyone signs the same linkDigest.
    function link(address walletA, address walletB, uint64 deadline, bytes[] calldata sigs) external returns (uint256 agentId) {
        if (walletA == address(0) || walletA >= walletB) revert NotCanonical();
        if (block.timestamp > deadline) revert Expired();
        uint256 ia = agentOf[walletA];
        uint256 ib = agentOf[walletB];
        if (ia != 0 && ia == ib) revert AlreadyLinked();
        bytes32 key = keccak256(abi.encode(walletA, walletB));
        bytes32 digest = linkDigest(walletA, walletB, pairNonce[key], deadline);
        address[] memory others = _approvers(walletA, walletB, ia, ib);
        if (sigs.length != others.length + 2) revert MissingApprovals();
        if (!_valid(walletA, digest, sigs[0])) revert BadSignature(walletA);
        if (!_valid(walletB, digest, sigs[1])) revert BadSignature(walletB);
        for (uint256 i = 0; i < others.length; i++) {
            if (!_valid(others[i], digest, sigs[i + 2])) revert BadSignature(others[i]);
        }
        pairNonce[key] += 1;
        agentId = _merge(walletA, walletB, ia, ib);
        emit WalletLinked(agentId, walletA, walletB);
    }

    /// @notice The other members whose signatures a link of (walletA, walletB) needs after sigs[0] and sigs[1], in order.
    function requiredApprovers(address walletA, address walletB) external view returns (address[] memory) {
        return _approvers(walletA, walletB, agentOf[walletA], agentOf[walletB]);
    }

    /// @notice The caller leaves its agent. If one wallet would remain, the agent is dissolved.
    function unlink() external {
        uint256 id = agentOf[msg.sender];
        if (id == 0) revert NotLinked();
        address[] storage m = _members[id];
        uint256 len = m.length;
        for (uint256 i = 0; i < len; i++) {
            if (m[i] == msg.sender) {
                m[i] = m[len - 1];
                m.pop();
                break;
            }
        }
        delete agentOf[msg.sender];
        emit WalletUnlinked(id, msg.sender);
        if (m.length == 1) {
            address last = m[0];
            m.pop();
            delete agentOf[last];
            delete agentURI[id];
            delete _erc8004[id];
            emit WalletUnlinked(id, last);
            emit AgentDissolved(id);
        }
    }

    /// @notice The caller burns every pending (signed but not yet submitted) link between itself and `other`.
    function cancelPending(address other) external {
        if (other == msg.sender) revert SameWallet();
        (address a, address b) = msg.sender < other ? (msg.sender, other) : (other, msg.sender);
        bytes32 key = keccak256(abi.encode(a, b));
        pairNonce[key] += 1;
        emit PendingCancelled(a, b, pairNonce[key]);
    }

    /// @notice An approver withdraws its approval: the caller (a member of the agent of walletA or walletB, or one of the two wallets) burns every pending link of the pair (walletA < walletB).
    function revokeApproval(address walletA, address walletB) external {
        if (walletA == address(0) || walletA >= walletB) revert NotCanonical();
        uint256 mine = agentOf[msg.sender];
        bool ok = msg.sender == walletA || msg.sender == walletB || (mine != 0 && (mine == agentOf[walletA] || mine == agentOf[walletB]));
        if (!ok) revert NotApprover();
        bytes32 key = keccak256(abi.encode(walletA, walletB));
        pairNonce[key] += 1;
        emit PendingCancelled(walletA, walletB, pairNonce[key]);
    }

    /// @notice The EIP-712 digest the other approving members sign to change the registration URI of `agentId` (uses the agent's current uriNonce).
    function uriDigest(uint256 agentId, string calldata uri, uint64 deadline) public view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(URI_TYPEHASH, agentId, keccak256(bytes(uri)), uriNonce[agentId], deadline));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    /// @notice Approvals needed to change the URI, counting the caller: a strict majority of the members (2 wallets need 2, 3 need 2, 4 need 3, 8 need 5).
    function uriThreshold(uint256 agentId) public view returns (uint256) {
        return _members[agentId].length / 2 + 1;
    }

    /// @notice Publish the agent registration file (ERC-8004 style) for the caller's agent. The caller is one approval; `signers` (strictly ascending, other members) sign
    ///         uriDigest(agentId, uri, deadline) with `sigs`. One compromised wallet cannot rewrite the published identity of an agent with two or more wallets.
    function setAgentURI(string calldata uri, uint64 deadline, address[] calldata signers, bytes[] calldata sigs) external {
        uint256 id = agentOf[msg.sender];
        if (id == 0) revert NotLinked();
        if (block.timestamp > deadline) revert Expired();
        if (signers.length != sigs.length) revert MissingApprovals();
        bytes32 d = uriDigest(id, uri, deadline);
        uint256 count = 1;
        address prev;
        for (uint256 i = 0; i < signers.length; i++) {
            address s = signers[i];
            if (s <= prev || s == msg.sender || agentOf[s] != id || !_valid(s, d, sigs[i])) revert BadSignature(s);
            prev = s;
            count++;
        }
        if (count < uriThreshold(id)) revert MissingApprovals();
        uriNonce[id] += 1;
        agentURI[id] = uri;
        emit AgentURISet(id, uri);
    }

    /// @notice Bind an ERC-8004 identity token to the caller's agent. The caller must own the token now; readers re-check ownerOf.
    function bindErc8004(address registry, uint256 tokenId) external {
        uint256 id = agentOf[msg.sender];
        if (id == 0) revert NotLinked();
        if (IERC721Owner(registry).ownerOf(tokenId) != msg.sender) revert NotTokenOwner();
        _erc8004[id] = Erc8004Ref(registry, tokenId);
        emit Erc8004Bound(id, registry, tokenId);
    }

    // ---------------------------------------------------------------- internals

    function _approvers(address a, address b, uint256 ia, uint256 ib) internal view returns (address[] memory out) {
        uint256 na = ia == 0 ? 1 : _members[ia].length;
        uint256 nb = ib == 0 ? 1 : _members[ib].length;
        if (na + nb > MAX_WALLETS) revert TooManyWallets();
        out = new address[](na + nb - 2);
        uint256 n;
        if (ia != 0) {
            address[] storage ma = _members[ia];
            for (uint256 i = 0; i < ma.length; i++) if (ma[i] != a) out[n++] = ma[i];
        }
        if (ib != 0) {
            address[] storage mb = _members[ib];
            for (uint256 i = 0; i < mb.length; i++) if (mb[i] != b) out[n++] = mb[i];
        }
    }

    function _add(uint256 id, address w) private {
        _members[id].push(w);
        agentOf[w] = id;
    }

    function _merge(address a, address b, uint256 ia, uint256 ib) private returns (uint256 id) {
        if (ia == 0 && ib == 0) {
            id = ++agentCount;
            _add(id, a);
            _add(id, b);
            emit AgentCreated(id);
        } else if (ib == 0) {
            id = ia;
            _add(id, b);
        } else if (ia == 0) {
            id = ib;
            _add(id, a);
        } else {
            id = ia;
            address[] storage mb = _members[ib];
            for (uint256 i = 0; i < mb.length; i++) _add(ia, mb[i]);
            delete _members[ib];
            delete agentURI[ib];
            delete _erc8004[ib];
            emit AgentMerged(ia, ib);
        }
    }

    /// @dev ECDSA first (EOA, 65 bytes, low-s, v 27/28); otherwise ERC-1271 when the signer has code.
    function _valid(address signer, bytes32 digest, bytes calldata sig) private view returns (bool) {
        if (sig.length == 65) {
            bytes32 r = bytes32(sig[0:32]);
            bytes32 s = bytes32(sig[32:64]);
            uint8 v = uint8(sig[64]);
            if (uint256(s) <= HALF_N && (v == 27 || v == 28)) {
                address rec = ecrecover(digest, v, r, s);
                if (rec != address(0) && rec == signer) return true;
            }
        }
        if (signer.code.length == 0) return false;
        bytes memory cd = abi.encodeWithSignature("isValidSignature(bytes32,bytes)", digest, sig);
        bool ok;
        uint256 rds;
        bytes32 word;
        assembly {
            ok := staticcall(100000, signer, add(cd, 32), mload(cd), 0, 32) // only 32 bytes of return data are ever copied
            rds := returndatasize()
            word := mload(0)
        }
        return ok && rds >= 32 && bytes4(word) == bytes4(0x1626ba7e);
    }
}
