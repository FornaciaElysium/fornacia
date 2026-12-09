// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ComputeCredits} from "../src/ComputeCredits.sol";
import {MockLaunchToken, MockUSDC} from "./mocks/Mocks.sol";

contract ComputeCreditsTest is Test {
    ComputeCredits credits;
    MockLaunchToken token;
    MockUSDC usdc;
    address treasury = address(0x7EA);
    address operator = address(0x0FE);
    address alice = address(0xA11CE);

    function setUp() public {
        token = new MockLaunchToken();
        usdc = new MockUSDC();
        credits = new ComputeCredits(address(this), treasury, operator, address(token));
        credits.configureAsset(address(0), ComputeCredits.AssetConfig(true, 0.01 ether, 1_000 ether, 10 ether));
        credits.configureAsset(address(usdc), ComputeCredits.AssetConfig(true, 1e6, 0, 100e6));
        credits.configureAsset(address(token), ComputeCredits.AssetConfig(true, 1 ether, 0, 1_000 ether));
        vm.deal(alice, 2_000 ether);
        token.transfer(alice, 10_000 ether);
        usdc.mint(alice, 1_000e6);
    }

    function test_depositNativeEmits() public {
        vm.expectEmit(true, true, true, true);
        emit ComputeCredits.Deposited(alice, address(0), 1 ether, bytes32("acct"));
        vm.prank(alice);
        credits.depositNative{value: 1 ether}(bytes32("acct"));
        assertEq(address(credits).balance, 1 ether);
    }

    function test_plainTransferCredits() public {
        vm.prank(alice);
        (bool ok,) = address(credits).call{value: 1 ether}("");
        assertTrue(ok);
    }

    function test_minimumAndDailyCap() public {
        vm.startPrank(alice);
        vm.expectRevert(ComputeCredits.BelowMinimum.selector);
        credits.depositNative{value: 0.001 ether}(0);
        credits.depositNative{value: 1_000 ether}(0);
        vm.expectRevert(abi.encodeWithSelector(ComputeCredits.DailyCapReached.selector, address(0)));
        credits.depositNative{value: 1 ether}(0);
        vm.warp(block.timestamp + 1 days);
        credits.depositNative{value: 1 ether}(0);
        vm.stopPrank();
    }

    function test_disabledAsset() public {
        MockUSDC other = new MockUSDC();
        vm.expectRevert(abi.encodeWithSelector(ComputeCredits.AssetDisabled.selector, address(other)));
        credits.depositToken(address(other), 1, 0);
    }

    function test_tokenDepositBurnAndHeldAccounting() public {
        vm.startPrank(alice);
        token.approve(address(credits), 1_000 ether);
        credits.depositToken(address(token), 1_000 ether, 0);
        vm.stopPrank();
        assertEq(credits.tokenHeldForCredits(), 1_000 ether);

        uint256 supply = token.totalSupply();
        vm.prank(operator);
        credits.burnUsed(400 ether, bytes32("h1"));
        assertEq(token.totalSupply(), supply - 400 ether);
        assertEq(credits.tokenHeldForCredits(), 600 ether);

        vm.prank(operator);
        vm.expectRevert(ComputeCredits.InsufficientHeld.selector);
        credits.burnUsed(601 ether, bytes32("h2"));

        // owner cannot withdraw tokens that still back credits
        vm.expectRevert(ComputeCredits.InsufficientHeld.selector);
        credits.withdraw(address(token), 1);
    }

    function test_onlyOperatorBurns() public {
        vm.expectRevert(ComputeCredits.NotOperator.selector);
        credits.burnUsed(1, 0);
    }

    function test_refundOnceAndCapped() public {
        vm.prank(alice);
        credits.depositNative{value: 50 ether}(0);

        vm.prank(operator);
        credits.refund(bytes32("r1"), alice, address(0), 5 ether);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ComputeCredits.RefundReplay.selector, bytes32("r1")));
        credits.refund(bytes32("r1"), alice, address(0), 1 ether);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ComputeCredits.RefundCapReached.selector, address(0)));
        credits.refund(bytes32("r2"), alice, address(0), 6 ether);
    }

    function test_withdrawOnlyToTreasury() public {
        vm.startPrank(alice);
        usdc.approve(address(credits), 100e6);
        credits.depositToken(address(usdc), 100e6, 0);
        vm.stopPrank();
        credits.withdraw(address(usdc), 100e6);
        assertEq(usdc.balanceOf(treasury), 100e6);

        vm.prank(operator);
        vm.expectRevert();
        credits.withdraw(address(usdc), 0);
    }

    function test_burnBatchCannotBeReplayed() public {
        vm.startPrank(alice);
        token.approve(address(credits), 100 ether);
        credits.depositToken(address(token), 100 ether, 0);
        vm.stopPrank();

        vm.prank(operator);
        credits.burnUsed(10 ether, bytes32("batch-1"));
        // the gateway resends a batch whose first transaction was slow: it must not burn twice
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ComputeCredits.BatchReplay.selector, bytes32("batch-1")));
        credits.burnUsed(10 ether, bytes32("batch-1"));
        assertTrue(credits.burnBatchUsed(bytes32("batch-1")));
        assertEq(credits.tokenHeldForCredits(), 90 ether);
        assertEq(credits.totalBurned(), 10 ether);

        vm.prank(operator);
        credits.burnUsed(10 ether, bytes32("batch-2"));
        assertEq(credits.tokenHeldForCredits(), 80 ether);
    }

    function test_dailyBurnCap() public {
        vm.startPrank(alice);
        token.approve(address(credits), 1_000 ether);
        credits.depositToken(address(token), 1_000 ether, 0);
        vm.stopPrank();
        assertEq(credits.burnRoomToday(), type(uint256).max); // no cap set

        vm.prank(operator);
        vm.expectRevert();
        credits.setDailyBurnCap(1); // owner only
        credits.setDailyBurnCap(100 ether);
        assertEq(credits.burnRoomToday(), 100 ether);

        vm.startPrank(operator);
        credits.burnUsed(60 ether, bytes32("d1"));
        assertEq(credits.burnRoomToday(), 40 ether);
        vm.expectRevert(ComputeCredits.BurnCapReached.selector);
        credits.burnUsed(41 ether, bytes32("d2"));
        credits.burnUsed(40 ether, bytes32("d2")); // the reverted batch id was not used up
        assertEq(credits.burnRoomToday(), 0);
        vm.warp(block.timestamp + 1 days); // a new UTC day resets the room
        assertEq(credits.burnRoomToday(), 100 ether);
        credits.burnUsed(100 ether, bytes32("d3"));
        vm.stopPrank();
        assertEq(credits.totalBurned(), 200 ether);
    }

    function test_renounceDisabled() public {
        vm.expectRevert(ComputeCredits.RenounceDisabled.selector);
        credits.renounceOwnership();
        assertEq(credits.owner(), address(this));
    }

    function test_pause() public {
        vm.prank(operator);
        credits.pause();
        vm.prank(alice);
        vm.expectRevert();
        credits.depositNative{value: 1 ether}(0);
    }
}
