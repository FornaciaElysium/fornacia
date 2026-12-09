// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {BuybackBurner, PoolKey, ILaunchRouter, IBurnableLaunchToken} from "../src/BuybackBurner.sol";
import {PriceOracle} from "../src/PriceOracle.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {MockRewardToken, MockPoolHook, MockLaunchRouter} from "./mocks/MontraMocks.sol";

contract BuybackBurnerTest is Test {
    bytes32 constant HYPE = keccak256("HYPE/USD");
    bytes32 constant TOKEN = keccak256("TOKEN/USD");
    MockRewardToken token;
    MockLaunchRouter router;
    PriceOracle oracle;
    BuybackBurner bb;
    address keeper = address(0x4EE);
    address treasury = address(0x7EA);

    function setUp() public {
        vm.warp(1_000_000);
        token = new MockRewardToken();
        token.setHook(address(new MockPoolHook(PoolKey(address(0), address(token), 0, 200, address(0x4444)))));
        router = new MockLaunchRouter(token);
        oracle = new PriceOracle(address(this));
        oracle.setReporter(address(this), true);
        oracle.configureFeed(HYPE, 1 days, 5_000, true);
        oracle.configureFeed(TOKEN, 1 days, 5_000, true);
        // HYPE $40, token $0.0002 => 200,000 tokens per HYPE, steady for 2 hours
        oracle.post(HYPE, 40e18);
        oracle.post(TOKEN, 2e14);
        vm.warp(block.timestamp + 2 hours);
        bb = new BuybackBurner(
            address(this), IBurnableLaunchToken(address(token)), ILaunchRouter(address(router)), oracle, HYPE, TOKEN, treasury, keeper
        );
        vm.deal(address(bb), 100 ether);
    }

    function test_buysAtFairPriceAndBurnsEverything() public {
        router.setRate(200_000e18); // fair
        uint256 supply = token.totalSupply();
        vm.prank(keeper);
        uint256 burned = bb.buyback(1 ether, block.timestamp + 60);
        assertEq(burned, 200_000 ether);
        assertEq(token.balanceOf(address(bb)), 0);
        assertEq(token.totalSupply(), supply); // minted by the swap, then burned
        assertEq(bb.totalBurned(), 200_000 ether);
        assertEq(address(bb).balance, 99 ether);
    }

    function test_refusesManipulatedPool() public {
        // pool pumped 10%: a buy returns ~9% fewer tokens than the TWAP implies -> over 3% slippage
        router.setRate(181_818e18);
        vm.prank(keeper);
        vm.expectRevert(MockLaunchRouter.TooLittleReceived.selector);
        bb.buyback(1 ether, block.timestamp + 60);
        // within slippage is fine
        router.setRate(196_000e18);
        vm.prank(keeper);
        bb.buyback(1 ether, block.timestamp + 60);
    }

    function test_minOutFollowsTwap() public {
        assertEq(bb.minAmountOut(1 ether), (200_000 ether * 9_700) / 10_000);
    }

    function test_limits() public {
        router.setRate(200_000e18);
        vm.expectRevert(BuybackBurner.NotKeeper.selector);
        bb.buyback(1 ether, block.timestamp + 60);

        vm.prank(keeper);
        vm.expectRevert(BuybackBurner.OverPerCall.selector);
        bb.buyback(6 ether, block.timestamp + 60);

        for (uint256 i; i < 10; i++) {
            vm.prank(keeper);
            bb.buyback(5 ether, block.timestamp + 60);
        }
        vm.prank(keeper);
        vm.expectRevert(BuybackBurner.OverDailyCap.selector);
        bb.buyback(1 ether, block.timestamp + 60);

        vm.warp(block.timestamp + 1 days);
        oracle.post(HYPE, 40e18);
        oracle.post(TOKEN, 2e14);
        vm.prank(keeper);
        bb.buyback(1 ether, block.timestamp + 60); // new day
    }

    function test_staleOracleBlocksBuys() public {
        router.setRate(200_000e18);
        vm.warp(block.timestamp + 2 days);
        vm.prank(keeper);
        vm.expectRevert();
        bb.buyback(1 ether, block.timestamp + 60);
    }

    function test_adminBounds() public {
        vm.expectRevert(BuybackBurner.BadLimits.selector);
        bb.setLimits(1_001, 1 hours, 1 ether, 1 ether); // >10% slippage
        vm.expectRevert(BuybackBurner.BadLimits.selector);
        bb.setLimits(100, 60, 1 ether, 1 ether); // TWAP too short
        vm.prank(keeper);
        vm.expectRevert();
        bb.setLimits(100, 1 hours, 1 ether, 1 ether);

        bb.returnToTreasury(10 ether);
        assertEq(treasury.balance, 10 ether);
    }

    function test_rejectsNonNativePool() public {
        MockRewardToken t2 = new MockRewardToken();
        t2.setHook(address(new MockPoolHook(PoolKey(address(0x1234), address(t2), 0, 200, address(0)))));
        vm.expectRevert(BuybackBurner.NotNativePool.selector);
        new BuybackBurner(address(this), IBurnableLaunchToken(address(t2)), ILaunchRouter(address(router)), oracle, HYPE, TOKEN, treasury, keeper);
    }

    // ---------------------------------------------------------------- audit fixes

    function test_rejectsZeroTreasury() public {
        vm.expectRevert(BuybackBurner.ZeroAddress.selector);
        new BuybackBurner(address(this), IBurnableLaunchToken(address(token)), ILaunchRouter(address(router)), oracle, HYPE, TOKEN, address(0), keeper);
    }

    function test_minOutRevertsInsteadOfTruncating() public {
        // a token priced at 1e-18 USD: 10 HYPE "fairly" buys more than uint128 tokens
        oracle.forcePost(TOKEN, 1);
        oracle.post(HYPE, 40e18);
        vm.warp(block.timestamp + 2 hours);
        oracle.post(HYPE, 40e18);
        uint256 expected = (uint256(10 ether) * 40e18 * 9_700) / 10_000;
        vm.expectRevert(abi.encodeWithSelector(SafeCast.SafeCastOverflowedUintDowncast.selector, 128, expected));
        bb.minAmountOut(10 ether); // used to wrap around to a tiny minimum
    }

    function test_disabledFeedHaltsBuys() public {
        router.setRate(200_000e18);
        oracle.configureFeed(TOKEN, 1 days, 5_000, false); // owner kill switch
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(PriceOracle.FeedDisabled.selector, TOKEN));
        bb.buyback(1 ether, block.timestamp + 60);
    }
}
