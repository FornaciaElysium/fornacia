// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {PoolKey, ILaunchRouter} from "../../src/BuybackBurner.sol";

/// Behaves like a Montra LaunchToken for what we use: burnable, pays holder rewards in native HYPE
/// to whoever calls claimRewards, knows its pool.
contract MockRewardToken is ERC20 {
    mapping(address => uint256) public earned;
    bool public claimBroken;
    address public hook;
    bytes32 public constant poolId = keccak256("pool");

    constructor() ERC20("Test", "TST") {
        _mint(msg.sender, 1_000_000_000 ether);
    }

    function setHook(address h) external {
        hook = h;
    }

    function rewardAsset() external pure returns (address) {
        return address(0);
    }

    /// test helper: credit `holder` with `msg.value` of rewards
    function accrue(address holder) external payable {
        earned[holder] += msg.value;
    }

    function breakClaim(bool b) external {
        claimBroken = b;
    }

    function claimRewards() external returns (uint256 amount) {
        require(!claimBroken, "claim broken");
        amount = earned[msg.sender];
        earned[msg.sender] = 0;
        if (amount > 0) {
            (bool ok,) = msg.sender.call{value: amount}("");
            require(ok, "pay");
        }
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockPoolHook {
    PoolKey internal k;

    constructor(PoolKey memory key_) {
        k = key_;
    }

    function poolKey(bytes32) external view returns (PoolKey memory) {
        return k;
    }
}

/// Swaps native HYPE for the token at `tokensPerHype` (1e18 scale), minting what it pays.
contract MockLaunchRouter {
    MockRewardToken public immutable token;
    uint256 public tokensPerHype;

    error TooLittleReceived();
    error Expired();

    constructor(MockRewardToken token_) {
        token = token_;
    }

    function setRate(uint256 r) external {
        tokensPerHype = r;
    }

    function swapExactIn(ILaunchRouter.SwapExactIn calldata s) external payable returns (uint256 out) {
        require(msg.value == s.amountIn && s.zeroForOne && s.key.currency1 == address(token), "bad swap");
        if (block.timestamp > s.deadline) revert Expired();
        out = (uint256(s.amountIn) * tokensPerHype) / 1e18;
        if (out < s.minAmountOut) revert TooLittleReceived();
        token.mint(s.recipient, out);
    }
}

/// A token whose rewards would be paid in the token itself (TokenStaking must refuse it).
contract MockSelfRewardToken is ERC20 {
    constructor() ERC20("Self", "SLF") {}

    function rewardAsset() external view returns (address) {
        return address(this);
    }
}

/// Pays native holder rewards like MockRewardToken but its claimRewards returns no data, which a
/// high-level `try token.claimRewards()` cannot decode.
contract MockNoReturnRewardToken is ERC20 {
    mapping(address => uint256) public earned;

    constructor() ERC20("NoRet", "NRT") {
        _mint(msg.sender, 1_000_000_000 ether);
    }

    function rewardAsset() external pure returns (address) {
        return address(0);
    }

    function accrue(address holder) external payable {
        earned[holder] += msg.value;
    }

    function claimRewards() external {
        uint256 amount = earned[msg.sender];
        earned[msg.sender] = 0;
        if (amount > 0) {
            (bool ok,) = msg.sender.call{value: amount}("");
            require(ok, "pay");
        }
    }
}
