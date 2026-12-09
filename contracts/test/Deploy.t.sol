// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {PoolKey} from "../src/BuybackBurner.sol";
import {MockRewardToken, MockPoolHook} from "./mocks/MontraMocks.sol";

contract DeployTest is Test {
    function test_deployScriptRunsAgainstALaunchedToken() public {
        MockRewardToken token = new MockRewardToken();
        token.setHook(address(new MockPoolHook(PoolKey(address(0), address(token), 0, 200, address(0x4444)))));
        vm.setEnv("TOKEN", vm.toString(address(token)));
        vm.setEnv("OWNER", vm.toString(address(0xA11CE)));
        vm.setEnv("TREASURY", vm.toString(address(0x7EA)));
        vm.setEnv("OPERATOR", vm.toString(address(0x0B)));
        vm.setEnv("REPORTER", vm.toString(address(0x0C)));
        new Deploy().run(); // reverts if any configuration call is not made by the owner
    }
}
