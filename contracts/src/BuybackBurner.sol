// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {PriceOracle} from "./PriceOracle.sol";

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

/// @notice Montra's LaunchRouter (https://montramarkets.xyz/docs/abis/LaunchRouter.json).
interface ILaunchRouter {
    struct SwapExactIn {
        PoolKey key;
        bool zeroForOne;
        uint128 amountIn;
        uint128 minAmountOut;
        address recipient;
        uint256 deadline;
    }

    function swapExactIn(SwapExactIn calldata s) external payable returns (uint256 amountOut);
}

interface IBurnableLaunchToken {
    function burn(uint256 amount) external;
    function poolId() external view returns (bytes32);
    function hook() external view returns (address);
}

interface IHookPoolKey {
    function poolKey(bytes32 poolId) external view returns (PoolKey memory);
}

/// @title BuybackBurner
/// @notice Holds HYPE set aside from platform profit, buys the token with it on its Montra pool
///         and burns every token bought, in the same transaction.
/// @dev Price guard: the swap must return at least what our oracle's TWAPs imply, minus
///      `maxSlippageBps`. A pool pushed above its average price makes the buy revert instead of
///      overpaying. Spending is limited per call and per UTC day. The owner can only change those
///      limits and the keeper, and can take unspent HYPE back to the treasury.
contract BuybackBurner is Ownable2Step, ReentrancyGuard {
    IBurnableLaunchToken public immutable token;
    ILaunchRouter public immutable router;
    PriceOracle public immutable oracle;
    bytes32 public immutable hypeFeed;
    bytes32 public immutable tokenFeed;
    address public immutable treasury;

    PoolKey public key;

    address public keeper;
    uint16 public maxSlippageBps;
    uint32 public twapWindow;
    uint128 public maxPerCall;
    uint128 public dailyCap;
    mapping(uint256 => uint256) public spentOnDay;

    uint256 public totalSpent;
    uint256 public totalBurned;

    event Funded(address indexed from, uint256 amount);
    event Bought(uint256 hypeIn, uint256 tokensBurned, uint256 minOut);
    event LimitsSet(uint16 maxSlippageBps, uint32 twapWindow, uint128 maxPerCall, uint128 dailyCap);
    event KeeperSet(address keeper);
    event Returned(uint256 amount);

    error NotKeeper();
    error NotNativePool();
    error OverPerCall();
    error OverDailyCap();
    error InsufficientBalance();
    error BadLimits();
    error TransferFailed();
    error ZeroAddress();

    constructor(
        address owner_,
        IBurnableLaunchToken token_,
        ILaunchRouter router_,
        PriceOracle oracle_,
        bytes32 hypeFeed_,
        bytes32 tokenFeed_,
        address treasury_,
        address keeper_
    ) Ownable(owner_) {
        // returnToTreasury can only ever pay `treasury`, which is immutable: it must be real
        if (treasury_ == address(0)) revert ZeroAddress();
        token = token_;
        router = router_;
        oracle = oracle_;
        hypeFeed = hypeFeed_;
        tokenFeed = tokenFeed_;
        treasury = treasury_;
        keeper = keeper_;
        PoolKey memory k = IHookPoolKey(token_.hook()).poolKey(token_.poolId());
        // we launch against native HYPE: currency0 is address(0), the token is currency1
        if (k.currency0 != address(0) || k.currency1 != address(token_)) revert NotNativePool();
        key = k;
        _setLimits(300, 1 hours, 5 ether, 50 ether); // small pieces: launch pools are thin
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    // ------------------------------------------------------------------ buyback

    /// @notice Spend `amountIn` HYPE on the token and burn all of it.
    function buyback(uint128 amountIn, uint256 deadline) external nonReentrant returns (uint256 burned) {
        if (msg.sender != keeper) revert NotKeeper();
        if (amountIn > maxPerCall) revert OverPerCall();
        if (amountIn > address(this).balance) revert InsufficientBalance();
        uint256 day = block.timestamp / 1 days;
        if (spentOnDay[day] + amountIn > dailyCap) revert OverDailyCap();
        spentOnDay[day] += amountIn;

        uint128 minOut = minAmountOut(amountIn);
        router.swapExactIn{value: amountIn}(
            ILaunchRouter.SwapExactIn({
                key: key,
                zeroForOne: true, // HYPE (currency0) -> token
                amountIn: amountIn,
                minAmountOut: minOut,
                recipient: address(this),
                deadline: deadline
            })
        );
        // burn everything held: what was just bought plus anything sent here to be burned
        burned = IERC20(address(token)).balanceOf(address(this));
        token.burn(burned);
        totalSpent += amountIn;
        totalBurned += burned;
        emit Bought(amountIn, burned, minOut);
    }

    /// @notice Least tokens a buy of `amountIn` HYPE must return: TWAP-implied amount less slippage.
    function minAmountOut(uint128 amountIn) public view returns (uint128) {
        uint256 hypeUsd = oracle.twap(hypeFeed, twapWindow); // USD per HYPE, 1e18
        uint256 tokenUsd = oracle.twap(tokenFeed, twapWindow); // USD per token, 1e18
        uint256 fair = (uint256(amountIn) * hypeUsd) / tokenUsd;
        // revert rather than truncate: a wrapped-around minimum would let the swap return almost nothing
        return SafeCast.toUint128((fair * (10_000 - maxSlippageBps)) / 10_000);
    }

    // ------------------------------------------------------------------ admin

    function setLimits(uint16 maxSlippageBps_, uint32 twapWindow_, uint128 maxPerCall_, uint128 dailyCap_) external onlyOwner {
        _setLimits(maxSlippageBps_, twapWindow_, maxPerCall_, dailyCap_);
    }

    function setKeeper(address keeper_) external onlyOwner {
        keeper = keeper_;
        emit KeeperSet(keeper_);
    }

    /// @notice Send unspent HYPE back to the treasury (never anywhere else).
    function returnToTreasury(uint256 amount) external onlyOwner nonReentrant {
        (bool ok,) = treasury.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Returned(amount);
    }

    function _setLimits(uint16 s, uint32 w, uint128 perCall, uint128 cap) internal {
        // slippage at most 10%; TWAP at least 15 minutes so one block cannot move it
        if (s > 1_000 || w < 15 minutes || perCall == 0 || cap < perCall) revert BadLimits();
        maxSlippageBps = s;
        twapWindow = w;
        maxPerCall = perCall;
        dailyCap = cap;
        emit LimitsSet(s, w, perCall, cap);
    }

    error RenounceDisabled();

    /// @dev Without an owner HYPE held for buybacks could never be returned to the treasury and limits could never change.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }
}
