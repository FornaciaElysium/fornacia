// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PriceOracle} from "../src/PriceOracle.sol";

contract PriceOracleTest is Test {
    PriceOracle oracle;
    bytes32 constant HYPE = keccak256("HYPE/USD");
    address reporter = address(0xBEEF);

    function setUp() public {
        vm.warp(1_000_000);
        oracle = new PriceOracle(address(this));
        oracle.setReporter(reporter, true);
        oracle.configureFeed(HYPE, 300, 1_000, true); // 5 min max age, 10% max move
    }

    function _post(uint256 p) internal {
        vm.prank(reporter);
        oracle.post(HYPE, p);
    }

    function test_latestAndStale() public {
        _post(40e18);
        (uint256 p,) = oracle.latest(HYPE);
        assertEq(p, 40e18);
        vm.warp(block.timestamp + 301);
        vm.expectRevert();
        oracle.latest(HYPE);
    }

    function test_onlyReporter() public {
        vm.expectRevert(PriceOracle.NotReporter.selector);
        oracle.post(HYPE, 1e18);
    }

    function test_deviationGuard() public {
        _post(40e18);
        vm.warp(block.timestamp + 10);
        vm.prank(reporter);
        vm.expectRevert(abi.encodeWithSelector(PriceOracle.Deviation.selector, 40e18, 50e18));
        oracle.post(HYPE, 50e18);
        oracle.forcePost(HYPE, 50e18); // owner override
        (uint256 p,) = oracle.latest(HYPE);
        assertEq(p, 50e18);
    }

    function test_twapTimeWeighted() public {
        _post(40e18);
        vm.warp(block.timestamp + 60);
        _post(42e18);
        vm.warp(block.timestamp + 60);
        // last 120s: 60s @40 + 60s @42 => 41
        assertEq(oracle.twap(HYPE, 120), 41e18);
        // last 60s: all @42
        assertEq(oracle.twap(HYPE, 60), 42e18);
        assertEq(oracle.conservative(HYPE, 120), 41e18);
    }

    function test_twapWindowTooLong() public {
        _post(40e18);
        vm.warp(block.timestamp + 30);
        vm.expectRevert(abi.encodeWithSelector(PriceOracle.WindowTooLong.selector, HYPE));
        oracle.twap(HYPE, 60);
    }

    function test_ringBufferWraps() public {
        for (uint256 i; i < 600; ++i) {
            vm.warp(block.timestamp + 10);
            _post(40e18 + (i % 2) * 1e18);
        }
        vm.warp(block.timestamp + 10);
        uint256 t = oracle.twap(HYPE, 1800);
        assertGt(t, 40e18);
        assertLt(t, 41e18);
        // older than buffer
        vm.expectRevert(abi.encodeWithSelector(PriceOracle.WindowTooLong.selector, HYPE));
        oracle.twap(HYPE, 10 * 600);
    }

    function testFuzz_twapWithinBounds(uint96 a, uint96 b, uint16 dt) public {
        vm.assume(a > 1e6 && b > 1e6 && dt > 0);
        oracle.configureFeed(HYPE, 300, 0, true); // no deviation guard
        _post(a);
        vm.warp(block.timestamp + dt);
        _post(b);
        vm.warp(block.timestamp + 1);
        uint256 lo = a < b ? a : b;
        uint256 hi = a < b ? b : a;
        uint256 t = oracle.twap(HYPE, uint32(dt) + 1);
        assertGe(t, lo);
        assertLe(t, hi);
    }
}
