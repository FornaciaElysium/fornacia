// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Minimal surface of Montra's LaunchHook used by this repo.
/// Signatures taken from https://montramarkets.xyz/docs/abis/LaunchHook.json.
interface ILaunchHook {
    /// Recipient-only. Sweeps, harvests the seed position and pays the whole creator tab to `to`.
    /// Fees are paid in the pool's quote asset (native HYPE when quote == address(0)).
    function claim(bytes32 poolId, address to) external returns (uint256 amount);
    function pendingCreator(bytes32 poolId) external view returns (uint256);
    function recipientOf(bytes32 poolId) external view returns (address);
}

/// @notice Minimal surface of a Montra LaunchToken.
interface ILaunchToken {
    function burn(uint256 amount) external;
    function poolId() external view returns (bytes32);
    function hook() external view returns (address);
}
