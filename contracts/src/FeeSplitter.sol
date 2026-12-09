// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ILaunchHook} from "./interfaces/IMontra.sol";

/// @title FeeSplitter
/// @notice Set as the creator-fee recipient of the token's Montra pool (HYPE quote). Anyone can
///         call `harvest()`: it claims the creator tab from the LaunchHook and splits all HYPE it
///         holds between the holder-rewards contract and the treasury. The split is fixed at
///         deploy so holders can rely on it.
contract FeeSplitter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;

    ILaunchHook public immutable hook;
    bytes32 public immutable poolId;
    address payable public immutable holderEarn;
    address payable public immutable treasury;
    uint16 public immutable holderBps;

    uint256 public totalToHolders;
    uint256 public totalToTreasury;

    event Harvested(uint256 claimedFromHook, uint256 toHolders, uint256 toTreasury);

    error TransferFailed();
    error ZeroAddress();

    constructor(address hook_, bytes32 poolId_, address payable holderEarn_, address payable treasury_, uint16 holderBps_) {
        if (hook_ == address(0) || holderEarn_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        require(holderBps_ <= BPS, "bps");
        hook = ILaunchHook(hook_);
        poolId = poolId_;
        holderEarn = holderEarn_;
        treasury = treasury_;
        holderBps = holderBps_;
    }

    receive() external payable {}

    /// @notice Pending creator fees still inside the hook (excludes HYPE already sitting here).
    function pendingInHook() external view returns (uint256) {
        return hook.pendingCreator(poolId);
    }

    function harvest() external nonReentrant returns (uint256 toHolders, uint256 toTreasury) {
        uint256 claimedAmt;
        if (hook.pendingCreator(poolId) > 0) {
            claimedAmt = hook.claim(poolId, address(this));
        }
        uint256 bal = address(this).balance;
        if (bal == 0) return (0, 0);
        toHolders = (bal * holderBps) / BPS;
        toTreasury = bal - toHolders;
        totalToHolders += toHolders;
        totalToTreasury += toTreasury;
        _pay(holderEarn, toHolders);
        _pay(treasury, toTreasury);
        emit Harvested(claimedAmt, toHolders, toTreasury);
    }

    /// @notice Stray ERC-20s (e.g. if the pool quote were wrapped) go to the treasury.
    function rescueToken(address token) external {
        IERC20(token).safeTransfer(treasury, IERC20(token).balanceOf(address(this)));
    }

    function _pay(address payable to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
