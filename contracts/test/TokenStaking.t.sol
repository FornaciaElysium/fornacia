// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TokenStaking} from "../src/TokenStaking.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {MockRewardToken, MockSelfRewardToken, MockNoReturnRewardToken} from "./mocks/MontraMocks.sol";

contract TokenStakingTest is Test {
    MockRewardToken token;
    TokenStaking st;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        vm.warp(1_000_000);
        token = new MockRewardToken();
        st = new TokenStaking(IERC20(address(token)), 7 days);
        token.transfer(alice, 1_000_000 ether);
        token.transfer(bob, 1_000_000 ether);
        vm.prank(alice);
        token.approve(address(st), type(uint256).max);
        vm.prank(bob);
        token.approve(address(st), type(uint256).max);
        vm.deal(address(this), 100 ether);
    }

    function _stake(address a, uint256 amt) internal {
        vm.prank(a);
        st.stake(amt);
    }

    function test_cooldownBounds() public {
        vm.expectRevert(TokenStaking.BadCooldown.selector);
        new TokenStaking(IERC20(address(token)), 1 hours);
        vm.expectRevert(TokenStaking.BadCooldown.selector);
        new TokenStaking(IERC20(address(token)), 31 days);
    }

    function test_stakeUnstakeCooldownWithdraw() public {
        _stake(alice, 100 ether);
        assertEq(st.staked(alice), 100 ether);
        assertEq(st.totalStaked(), 100 ether);

        vm.prank(alice);
        vm.expectRevert(TokenStaking.InsufficientStake.selector);
        st.requestUnstake(101 ether);

        vm.prank(alice);
        st.requestUnstake(40 ether);
        assertEq(st.staked(alice), 60 ether);
        (uint128 amt, uint64 readyAt) = st.unbonding(alice);
        assertEq(amt, 40 ether);
        assertEq(readyAt, block.timestamp + 7 days);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenStaking.NotReady.selector, readyAt));
        st.withdraw(alice);

        vm.warp(readyAt);
        uint256 before = token.balanceOf(alice);
        vm.prank(alice);
        st.withdraw(alice);
        assertEq(token.balanceOf(alice) - before, 40 ether);
        vm.prank(alice);
        vm.expectRevert(TokenStaking.NothingToWithdraw.selector);
        st.withdraw(alice);
    }

    function test_restakeCancelsUnbonding() public {
        _stake(alice, 100 ether);
        vm.prank(alice);
        st.requestUnstake(100 ether);
        vm.prank(alice);
        st.restake();
        assertEq(st.staked(alice), 100 ether);
        assertEq(st.totalUnbonding(), 0);
    }

    function test_rewardsSharedByStake() public {
        _stake(alice, 300 ether);
        _stake(bob, 100 ether);
        token.accrue{value: 4 ether}(address(st)); // Montra rewards earned by the staking contract

        assertEq(st.pendingRewards(alice), 0); // not collected yet
        st.harvest();
        assertApproxEqAbs(st.pendingRewards(alice), 3 ether, 1);
        assertApproxEqAbs(st.pendingRewards(bob), 1 ether, 1);

        vm.prank(alice);
        uint256 got = st.claimRewards(alice);
        assertApproxEqAbs(got, 3 ether, 1);
        assertApproxEqAbs(alice.balance, 3 ether, 1);
    }

    function test_lateStakerDoesNotTakeEarlierRewards() public {
        _stake(alice, 100 ether);
        token.accrue{value: 1 ether}(address(st));
        _stake(bob, 100 ether); // stake() collects first: the 1 HYPE belongs to alice only
        assertApproxEqAbs(st.pendingRewards(alice), 1 ether, 1);
        assertEq(st.pendingRewards(bob), 0);
    }

    function test_unbondingTokensStopEarning() public {
        _stake(alice, 100 ether);
        _stake(bob, 100 ether);
        vm.prank(bob);
        st.requestUnstake(100 ether);
        token.accrue{value: 2 ether}(address(st));
        st.harvest();
        assertApproxEqAbs(st.pendingRewards(alice), 2 ether, 1);
        assertEq(st.pendingRewards(bob), 0);
    }

    function test_brokenRewardClaimNeverBlocksExit() public {
        _stake(alice, 100 ether);
        token.breakClaim(true);
        vm.prank(alice);
        st.requestUnstake(100 ether);
        vm.warp(block.timestamp + 7 days);
        vm.prank(alice);
        st.withdraw(alice);
        assertEq(st.staked(alice), 0);
        assertEq(token.balanceOf(address(st)), 0);
    }

    function test_dustStakeRefusedSoLaterStakesCannotOverflow() public {
        vm.prank(alice);
        vm.expectRevert(TokenStaking.BelowMinimum.selector);
        st.stake(1);
        _stake(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(TokenStaking.BelowMinimum.selector);
        st.requestUnstake(1 ether - 1); // would leave 1 wei staked
        token.accrue{value: 50 ether}(address(st)); // large reward on the smallest allowed stake
        _stake(bob, 900_000 ether); // still works
        assertApproxEqAbs(st.pendingRewards(alice), 50 ether, 1);
    }

    function test_solvencyFuzz(uint96 a, uint96 b, uint64 r1, uint64 r2) public {
        vm.assume(a > 0 && b > 0);
        uint256 sa = uint256(a) % 999_000 ether + 1 ether;
        uint256 sb = uint256(b) % 999_000 ether + 1 ether;
        _stake(alice, sa);
        token.accrue{value: uint256(r1) % 10 ether}(address(st));
        _stake(bob, sb);
        token.accrue{value: uint256(r2) % 10 ether}(address(st));
        st.harvest();
        vm.prank(alice);
        st.claimRewards(alice);
        vm.prank(bob);
        st.claimRewards(bob);
        // everything paid out came from what was earned; the contract never owes more than it holds
        assertLe(st.reserved(), address(st).balance);
        assertLe(alice.balance + bob.balance, uint256(r1) % 10 ether + uint256(r2) % 10 ether);
    }

    // ---------------------------------------------------------------- audit fixes

    function test_refusesRewardsPaidInTheStakedToken() public {
        MockSelfRewardToken t = new MockSelfRewardToken();
        vm.expectRevert(TokenStaking.BadRewardAsset.selector);
        new TokenStaking(IERC20(address(t)), 7 days);
    }

    function test_claimReturningNoDataNeverBlocksExitAndStillPays() public {
        MockNoReturnRewardToken t = new MockNoReturnRewardToken();
        TokenStaking s = new TokenStaking(IERC20(address(t)), 7 days);
        t.transfer(alice, 100 ether);
        vm.startPrank(alice);
        t.approve(address(s), type(uint256).max);
        s.stake(100 ether);
        vm.stopPrank();

        t.accrue{value: 1 ether}(address(s));
        // a high-level try/catch would revert decoding the empty return data here
        vm.prank(alice);
        s.requestUnstake(100 ether);
        // the rewards were still collected and credited
        assertEq(address(s).balance, 1 ether);
        assertApproxEqAbs(s.pendingRewards(alice), 1 ether, 1);

        vm.warp(block.timestamp + 7 days);
        vm.startPrank(alice);
        s.withdraw(alice);
        s.claimRewards(alice);
        vm.stopPrank();
        assertEq(t.balanceOf(alice), 100 ether);
        assertApproxEqAbs(alice.balance, 1 ether, 1);
    }

    function test_unbondingAmountNeverTruncated() public {
        uint256 huge = uint256(type(uint128).max) + 1;
        token.mint(alice, huge + 1 ether);
        _stake(alice, huge + 1 ether);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SafeCast.SafeCastOverflowedUintDowncast.selector, 128, huge));
        st.requestUnstake(huge); // used to record 0 unbonding and lose the tokens
        assertEq(st.staked(alice), huge + 1 ether);
    }
}
