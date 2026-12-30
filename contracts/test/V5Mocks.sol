// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// ERC-20 test double for the v5 tests. Modes (set with setMode):
///   0 normal
///   1 moves the tokens but answers with a single byte (malformed return data, #1881)
///   2 answers `true` but moves nothing (dishonest token, #936)
/// `blocked` addresses can neither send nor receive (paused / blocklisted token, #1720). transferFrom is always normal.
contract OddToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blocked;
    uint8 public mode;

    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function setMode(uint8 m) external { mode = m; }
    function setBlocked(address a, bool b) external { blocked[a] = b; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }

    function transfer(address to, uint256 a) external returns (bool) {
        require(!blocked[to] && !blocked[msg.sender], "blocked");
        if (mode == 2) return true;
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        if (mode == 1) {
            assembly {
                mstore(0, 1)
                return(31, 1)
            }
        }
        return true;
    }

    function transferFrom(address f, address t, uint256 a) external returns (bool) {
        require(!blocked[f] && !blocked[t], "blocked");
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[t] += a;
        return true;
    }
}

/// An ETH receiver that rejects ETH until switched on. `pullEscrow` / `pullAny` call claim functions as this contract.
contract V5Rejecter {
    bool public accept;
    function set(bool a) external { accept = a; }
    receive() external payable { require(accept, "no"); }
    function call_(address target, bytes calldata data) external returns (bool ok) { (ok, ) = target.call(data); }
}

contract V5Feed {
    uint256 public px;
    function set(uint256 v) external { px = v; }
}
