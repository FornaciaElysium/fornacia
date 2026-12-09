// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract MockLaunchToken is ERC20 {
    constructor() ERC20("Test", "TST") {
        _mint(msg.sender, 1_000_000_000 ether);
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}

contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Behaves like Montra's LaunchHook.claim: recipient-only, pays the native tab to `to`.
contract MockLaunchHook {
    mapping(bytes32 => uint256) public pendingCreator;
    mapping(bytes32 => address) public recipientOf;

    function accrue(bytes32 poolId, address recipient) external payable {
        pendingCreator[poolId] += msg.value;
        recipientOf[poolId] = recipient;
    }

    function claim(bytes32 poolId, address to) external returns (uint256 amount) {
        require(msg.sender == recipientOf[poolId], "not recipient");
        amount = pendingCreator[poolId];
        pendingCreator[poolId] = 0;
        (bool ok,) = to.call{value: amount}("");
        require(ok, "pay");
    }
}
