// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {PoolKey, BuybackBurner} from "../src/BuybackBurner.sol";
import {ComputeCredits} from "../src/ComputeCredits.sol";
import {PriceOracle} from "../src/PriceOracle.sol";
import {UsageReceipts} from "../src/UsageReceipts.sol";
import {HolderEarn} from "../src/HolderEarn.sol";
import {MockRewardToken, MockPoolHook} from "./mocks/MontraMocks.sol";

contract DeployTest is Test {
    address constant OWNER = address(0xA11CE);
    address constant TREASURY = address(0x7EA);
    address constant OPERATOR = address(0x0B);
    address constant REPORTER = address(0x0C);
    MockRewardToken token;

    function setUp() public {
        token = new MockRewardToken();
        token.setHook(address(new MockPoolHook(PoolKey(address(0), address(token), 0, 200, address(0x4444)))));
        vm.setEnv("TOKEN", vm.toString(address(token)));
        vm.setEnv("OWNER", vm.toString(OWNER));
        vm.setEnv("TREASURY", vm.toString(TREASURY));
        vm.setEnv("OPERATOR", vm.toString(OPERATOR));
        vm.setEnv("REPORTER", vm.toString(REPORTER));
    }

    function test_deployScriptRunsAgainstALaunchedToken() public {
        Deploy.Deployed memory d = new Deploy().run(); // reverts if any configuration call is not made by the owner

        // ownership is offered to OWNER on every owned contract (Ownable2Step)
        assertEq(d.oracle.pendingOwner(), OWNER);
        assertEq(d.credits.pendingOwner(), OWNER);
        assertEq(d.receipts.pendingOwner(), OWNER);
        assertEq(d.earn.pendingOwner(), OWNER);
        assertEq(d.buyback.pendingOwner(), OWNER);
        vm.startPrank(OWNER);
        d.oracle.acceptOwnership();
        d.credits.acceptOwnership();
        d.receipts.acceptOwnership();
        d.earn.acceptOwnership();
        d.buyback.acceptOwnership();
        vm.stopPrank();
        assertEq(d.oracle.owner(), OWNER);
        assertEq(d.buyback.owner(), OWNER);

        // the owner can never give ownership away by mistake: funds and limits would be frozen
        vm.startPrank(OWNER);
        vm.expectRevert(ComputeCredits.RenounceDisabled.selector);
        d.credits.renounceOwnership();
        vm.expectRevert(PriceOracle.RenounceDisabled.selector);
        d.oracle.renounceOwnership();
        vm.expectRevert(UsageReceipts.RenounceDisabled.selector);
        d.receipts.renounceOwnership();
        vm.expectRevert(HolderEarn.RenounceDisabled.selector);
        d.earn.renounceOwnership();
        vm.expectRevert(BuybackBurner.RenounceDisabled.selector);
        d.buyback.renounceOwnership();
        vm.stopPrank();
        assertEq(d.credits.owner(), OWNER);

        // burns are capped at 1% of the supply per day
        assertEq(d.credits.dailyBurnCap(), token.totalSupply() / 100);

        // hot keys get only their narrow roles
        assertTrue(d.oracle.isReporter(REPORTER));
        assertFalse(d.oracle.isReporter(OPERATOR));
        assertEq(d.credits.operator(), OPERATOR);
        assertEq(d.receipts.operator(), OPERATOR);
        assertEq(d.earn.distributor(), OPERATOR);
        assertEq(d.buyback.keeper(), OPERATOR);

        // money only flows to the treasury / holders
        assertEq(d.credits.treasury(), TREASURY);
        assertEq(d.buyback.treasury(), TREASURY);
        assertEq(d.splitter.treasury(), TREASURY);
        assertEq(d.splitter.holderEarn(), address(d.earn));
        assertEq(d.splitter.holderBps(), 5_000);
        assertEq(d.credits.projectToken(), address(token));
        assertEq(address(d.staking.token()), address(token));
        assertEq(d.staking.cooldown(), 7 days);
        assertEq(d.earn.rootDelay(), 6 hours);
        assertEq(d.oracle.minPostInterval(), 1 minutes);
        (uint32 maxAge,,,, bool enabled) = d.oracle.feeds(keccak256(bytes("HYPE/USD")));
        assertEq(maxAge, 30 minutes);
        assertTrue(enabled);

        // a zero OWNER would leave the deployer key owning everything: refused. (Kept in this test,
        // not a separate one, because env vars are process-wide and tests run in parallel.)
        vm.setEnv("OWNER", vm.toString(address(0)));
        Deploy dep = new Deploy();
        vm.expectRevert(bytes("zero TOKEN/OWNER/TREASURY"));
        dep.run();
        vm.setEnv("OWNER", vm.toString(OWNER));
    }
}
