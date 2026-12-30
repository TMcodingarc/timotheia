// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

interface IERC20Permit {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
}

/// @title BullEscrow
/// @notice Non-custodial two-party OTC escrow. The buyer pays (ETH or an ERC-20), the seller delivers an ERC-20.
///         The swap settles atomically in the transaction of whoever funds second. There is no owner, no admin,
///         no upgrade path and no pause: nobody except the two parties can move the funds.
/// @dev    v5 (on top of v3): (a) the seller's Consent now also binds feeBps (the fee of Bull's quote), EIP-712 domain version is "5";
///         (b) payout helpers never trust a token's return value alone: the return data is never abi.decoded as a bool (a malformed
///         return cannot revert a payout; the balance change decides) and this contract's balance must really drop by the amount, otherwise the amount is credited to
///         owed[token][account] (pull with claim / claimTo); (c) claim(token) pays msg.sender and claimTo(token, to) pays any wallet, so an
///         account that cannot receive the asset can always pull it elsewhere.
///         v3. Changes after the bug bounty: (1) the seller's consent to the exact deal terms (payout, price, deadline) is an EIP-712
///         signature checked in createDeal, so a buyer cannot set the payout or invent a deal for a seller; (2) funding with a permit by
///         anyone other than the seller needs a second seller signature over this deal id, and a failed permit never falls back to an
///         old allowance; (3) every fee quote works once; (4) a payout that cannot be sent (a contract that rejects ETH, a blacklisted
///         address) is credited and can be pulled with claim(), so it can never lock the deal.
contract BullEscrow {
    enum Status { None, Open, Settled, Cancelled }

    struct Deal {
        address buyer;
        address seller;
        address sellToken;   // ERC-20 the seller delivers
        uint256 sellAmount;
        address payToken;    // address(0) = native ETH
        uint256 payAmount;
        uint64 deadline;     // after this, anyone can cancel and refund both sides
        bool buyerFunded;
        bool sellerFunded;
        Status status;
        address sellerPayout; // Ghost mode: where the seller's proceeds go (a different address than the depositor)
        address buyerReceive; // where the buyer's tokens go (defaults to the buyer)
        uint16 feeBps;        // fixed at creation, taken from the payment on settlement
    }

    /// @notice Inputs of a deal, grouped to keep the function readable.
    struct DealParams {
        address seller;        // wallet that deposits the tokens (Ghost mode: a one-time wallet)
        address sellerPayout;  // receives the proceeds (0x0 = seller)
        address buyerReceive;  // receives the tokens (0x0 = buyer)
        address sellToken;
        uint256 sellAmount;
        address payToken;      // address(0) = native ETH
        uint256 payAmount;
        uint64 deadline;
    }

    /// @notice Fee quote signed by `feeSigner`. The fee depends on the USD value of the deal (tiers set by Bull), which the
    ///         contract cannot know, so Bull signs it. The signer can only pick a fee up to MAX_FEE_BPS and cannot touch funds.
    struct Quote {
        uint16 feeBps;
        uint64 expiry;
        bytes sig;
    }

    /// @notice The seller's signed consent (EIP-712) to the exact terms. `validUntil` is when the consent stops being valid.
    struct Consent {
        uint64 validUntil;
        bytes sig;
    }

    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant CONSENT_TYPEHASH = keccak256("Consent(address buyer,address seller,address sellerPayout,address buyerReceive,address sellToken,uint256 sellAmount,address payToken,uint256 payAmount,uint64 deadline,uint64 validUntil,uint16 feeBps)");
    bytes32 private constant FUND_TYPEHASH = keccak256("Fund(uint256 id,address seller,address sellToken,uint256 sellAmount,uint256 permitDeadline)");
    bytes32 public immutable DOMAIN_SEPARATOR;

    uint16 public constant MAX_FEE_BPS = 250; // hard cap: 2.5%, enforced for every deal
    address public immutable treasury;
    address public immutable feeSigner;

    uint256 public nextId = 1;
    mapping(uint256 => Deal) internal _deals;
    mapping(bytes32 => bool) public usedQuote;                       // a fee quote can open exactly one deal
    mapping(bytes32 => bool) public usedConsent;                     // a seller consent can open exactly one deal
    mapping(address => mapping(address => uint256)) public owed;     // token (0 = ETH) => account => amount that could not be sent

    uint256 private _lock = 1;

    event DealCreated(uint256 indexed id, address indexed buyer, address indexed seller, uint16 feeBps);
    event Funded(uint256 indexed id, address indexed by);
    event Settled(uint256 indexed id, uint256 fee);
    event Cancelled(uint256 indexed id, address indexed by);
    event Owed(address indexed token, address indexed to, uint256 amount);
    event Claimed(address indexed token, address indexed to, uint256 amount);

    error NotParty();
    error BadState();
    error BadInput();
    error WrongAmount();
    error TransferFailed();
    error Reentrancy();
    error BadQuote();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address _treasury, address _feeSigner) {
        if (_treasury == address(0) || _feeSigner == address(0)) revert BadInput();
        treasury = _treasury;
        feeSigner = _feeSigner;
        DOMAIN_SEPARATOR = keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("BullEscrow"), keccak256("5"), block.chainid, address(this)));
    }

    /// @notice Reads a deal. Returned as one struct: the ABI encoding is the same as 13 separate return values.
    function deals(uint256 id) external view returns (Deal memory) {
        return _deals[id];
    }

    /// @notice The buyer opens a deal. `p.seller` is the address that will deposit the tokens (in Ghost mode a fresh
    ///         one-time wallet). `p.sellerPayout` receives the proceeds, so the payout never touches the depositing
    ///         wallet. `p.buyerReceive` receives the tokens (0x0 = the buyer). `q` is Bull's signed fee quote for exactly
    ///         these parameters and `c` is the seller's EIP-712 consent to them (the seller must be an ordinary wallet, not a contract).
    function createDeal(DealParams calldata p, Quote calldata q, Consent calldata c) external returns (uint256 id) {
        if (p.seller == address(0) || p.seller == msg.sender) revert BadInput();
        if (p.sellToken == address(0) || p.sellToken == p.payToken) revert BadInput();
        if (p.sellAmount == 0 || p.payAmount == 0) revert BadInput();
        if (p.deadline <= block.timestamp) revert BadInput();
        if (p.sellerPayout == address(this) || p.buyerReceive == address(this)) revert BadInput();
        if (q.feeBps > MAX_FEE_BPS || block.timestamp > q.expiry) revert BadQuote();
        (address signer, bytes32 qh) = _quoteSigner(p, q);
        if (signer != feeSigner || usedQuote[qh]) revert BadQuote();
        usedQuote[qh] = true;
        // The seller consented to exactly these terms (price, payout, receiver, deadline) for this buyer.
        (address cs, bytes32 ch) = _consentSigner(p, c, q.feeBps);
        if (block.timestamp > c.validUntil || cs != p.seller || usedConsent[ch]) revert NotParty();
        usedConsent[ch] = true;

        id = nextId++;
        Deal storage d = _deals[id];
        d.buyer = msg.sender;
        d.seller = p.seller;
        d.sellToken = p.sellToken;
        d.sellAmount = p.sellAmount;
        d.payToken = p.payToken;
        d.payAmount = p.payAmount;
        d.deadline = p.deadline;
        d.status = Status.Open;
        d.sellerPayout = p.sellerPayout == address(0) ? p.seller : p.sellerPayout;
        d.buyerReceive = p.buyerReceive == address(0) ? msg.sender : p.buyerReceive;
        d.feeBps = q.feeBps;
        emit DealCreated(id, msg.sender, p.seller, q.feeBps);
    }

    /// @notice Buyer deposits the payment. For ERC-20 payments, approve this contract first.
    function fundPayment(uint256 id) external payable nonReentrant {
        Deal storage d = _deals[id];
        if (d.status != Status.Open || block.timestamp > d.deadline) revert BadState();
        if (msg.sender != d.buyer) revert NotParty();
        if (d.buyerFunded) revert BadState();

        d.buyerFunded = true; // effects before interactions
        if (d.payToken == address(0)) {
            if (msg.value != d.payAmount) revert WrongAmount();
        } else {
            if (msg.value != 0) revert WrongAmount();
            _pull(d.payToken, msg.sender, d.payAmount);
        }
        emit Funded(id, msg.sender);
        _maybeSettle(id, d);
    }

    /// @notice Seller deposits the tokens. Approve this contract first.
    function fundTokens(uint256 id) external nonReentrant {
        Deal storage d = _deals[id];
        if (d.status != Status.Open || block.timestamp > d.deadline) revert BadState();
        if (msg.sender != d.seller) revert NotParty();
        if (d.sellerFunded) revert BadState();

        d.sellerFunded = true;
        _pull(d.sellToken, msg.sender, d.sellAmount);
        emit Funded(id, msg.sender);
        _maybeSettle(id, d);
    }

    /// @notice Gasless deposit for the seller (Ghost mode). The seller signs an EIP-2612 permit offline with the one-time wallet and a
    ///         `Fund` message (EIP-712) for exactly this deal; a relayer submits both and pays the gas. Nobody else can use the
    ///         permit for another deal, and a failed permit only works if the allowance it set (front-run) covers the deal and the Fund signature is valid. The seller can always fund
    ///         directly (with a permit or an approval) without the second signature.
    function fundTokensWithPermit(uint256 id, uint256 permitDeadline, uint8 v, bytes32 r, bytes32 s, bytes calldata fundSig) external nonReentrant {
        Deal storage d = _deals[id];
        if (d.status != Status.Open || block.timestamp > d.deadline) revert BadState();
        if (d.sellerFunded) revert BadState();

        bool permitted;
        try IERC20Permit(d.sellToken).permit(d.seller, address(this), d.sellAmount, permitDeadline, v, r, s) { permitted = true; } catch {}
        if (msg.sender != d.seller) {
            // The seller's Fund signature (this deal only) is what authorises a relayer. If somebody front-ran the permit, it is
            // already used and `permitted` is false: that is fine as long as the allowance it set covers the deal.
            if (!permitted && IERC20(d.sellToken).allowance(d.seller, address(this)) < d.sellAmount) revert NotParty();
            if (_fundSigner(id, d, permitDeadline, fundSig) != d.seller) revert NotParty();
        }

        d.sellerFunded = true;
        _pull(d.sellToken, d.seller, d.sellAmount);
        emit Funded(id, d.seller);
        _maybeSettle(id, d);
    }

    /// @notice Pulls an amount that could not be sent earlier (for example a contract that rejected ETH). `token` = address(0) for ETH.
    function claim(address token) external nonReentrant {
        uint256 amount = owed[token][msg.sender];
        if (amount == 0) revert BadState();
        owed[token][msg.sender] = 0;
        _sendOrRevert(token, msg.sender, amount);
        emit Claimed(token, msg.sender, amount);
    }

    /// @notice Like `claim`, but sends the credit to another wallet (for an account that can never receive the asset itself).
    function claimTo(address token, address to) external nonReentrant {
        if (to == address(0)) revert BadInput();
        uint256 amount = owed[token][msg.sender];
        if (amount == 0) revert BadState();
        owed[token][msg.sender] = 0;
        _sendOrRevert(token, to, amount);
        emit Claimed(token, to, amount);
    }

    /// @notice Cancel an unsettled deal and refund whatever was deposited.
    ///         Either party can cancel at any time before settlement. After the deadline, anyone can.
    function cancel(uint256 id) external nonReentrant {
        Deal storage d = _deals[id];
        if (d.status != Status.Open) revert BadState();
        if (msg.sender != d.buyer && msg.sender != d.seller && block.timestamp <= d.deadline) revert NotParty();

        d.status = Status.Cancelled;
        bool bf = d.buyerFunded;
        bool sf = d.sellerFunded;
        d.buyerFunded = false;
        d.sellerFunded = false;

        if (bf) _send(d.payToken, d.buyer, d.payAmount);
        if (sf) _send(d.sellToken, d.seller, d.sellAmount);
        emit Cancelled(id, msg.sender);
    }

    // ---- internals ----

    function _maybeSettle(uint256 id, Deal storage d) private {
        if (!(d.buyerFunded && d.sellerFunded)) return;
        d.status = Status.Settled;

        uint256 fee = (d.payAmount * d.feeBps) / 10_000;
        _send(d.sellToken, d.buyerReceive, d.sellAmount);
        _send(d.payToken, d.sellerPayout, d.payAmount - fee);
        if (fee > 0) _send(d.payToken, treasury, fee);
        emit Settled(id, fee);
    }

    /// @dev The quote binds chain, contract, buyer and every deal parameter, so it cannot be reused for another deal.
    ///      Hash = keccak256(abi.encode(chainid, this, buyer, keccak256(abi.encode(params)), feeBps, expiry)).
    function _quoteHash(DealParams calldata p, uint16 feeBps, uint64 expiry) private view returns (bytes32) {
        DealParams memory m = p;
        bytes32 ph = keccak256(abi.encode(m));
        return keccak256(abi.encode(block.chainid, address(this), msg.sender, ph, feeBps, expiry));
    }

    function _quoteSigner(DealParams calldata p, Quote calldata q) private view returns (address, bytes32) {
        bytes32 h = _quoteHash(p, q.feeBps, q.expiry);
        return (_recover(keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)), q.sig), h);
    }

    /// @dev EIP-712 digest of the seller's consent. Built in two parts to stay clear of "stack too deep". v5: also binds the feeBps of the quote.
    function _consentSigner(DealParams calldata p, Consent calldata c, uint16 feeBps) private view returns (address, bytes32) {
        bytes memory b = abi.encode(CONSENT_TYPEHASH, msg.sender, p.seller, p.sellerPayout, p.buyerReceive);
        b = bytes.concat(b, abi.encode(p.sellToken, p.sellAmount, p.payToken, p.payAmount, p.deadline, c.validUntil, feeBps));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, keccak256(b)));
        return (_recover(digest, c.sig), digest);
    }

    function _fundSigner(uint256 id, Deal storage d, uint256 permitDeadline, bytes calldata sig) private view returns (address) {
        bytes32 sh = keccak256(abi.encode(FUND_TYPEHASH, id, d.seller, d.sellToken, d.sellAmount, permitDeadline));
        return _recover(keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, sh)), sig);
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

    /// @dev Pull exactly `amount`. Fee-on-transfer / tax tokens are rejected on purpose. A malformed return value is a clean TransferFailed.
    function _pull(address token, address from, uint256 amount) private {
        (bool b0, uint256 bal0) = _bal(token);
        if (!b0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(IERC20.transferFrom.selector, from, address(this), amount));
        if (!_retOk(ok, ret)) revert TransferFailed();
        (bool b1, uint256 bal1) = _bal(token);
        if (!b1 || bal1 < bal0 || bal1 - bal0 != amount) revert WrongAmount();
    }

    /// @dev Sends ETH (token 0) or an ERC-20. If the receiver cannot take it, the amount is credited (see `owed`, `claim`) instead of reverting,
    ///      so one bad payout address can never lock a deal.
    function _send(address token, address to, uint256 amount) private {
        if (!_trySend(token, to, amount)) {
            owed[token][to] += amount;
            emit Owed(token, to, amount);
        }
    }

    function _sendOrRevert(address token, address to, uint256 amount) private {
        if (!_trySend(token, to, amount)) revert TransferFailed();
    }

    /// @dev ETH: plain call. ERC-20: the call must succeed, a return value of 32 bytes or more must start with a 1 word (a shorter or malformed one is not decoded: the balance check decides), and this contract's balance must drop
    ///      by at least `amount` (a token that says "true" without moving tokens counts as failed, so the amount is credited, not lost). Never reverts.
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

    /// @dev Return-data check that cannot revert (no abi.decode of a bool): under 32 bytes (empty, USDT style, or malformed) is not decoded, the balance check of the caller decides; otherwise the first word must be exactly 1.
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
