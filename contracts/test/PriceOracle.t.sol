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
        vm.warp(block.timestamp + 60);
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
            vm.warp(block.timestamp + 60);
            _post(40e18 + (i % 2) * 1e18);
        }
        vm.warp(block.timestamp + 60);
        uint256 t = oracle.twap(HYPE, 1800);
        assertGt(t, 40e18);
        assertLt(t, 41e18);
        // the whole buffer (512 posts, 60s apart) is usable; one second further back is not
        assertGt(oracle.twap(HYPE, 512 * 60), 40e18);
        vm.expectRevert(abi.encodeWithSelector(PriceOracle.WindowTooLong.selector, HYPE));
        oracle.twap(HYPE, 512 * 60 + 1);
    }

    function testFuzz_twapWithinBounds(uint96 a, uint96 b, uint16 dt) public {
        vm.assume(a > 1e6 && b > 1e6);
        dt = uint16(bound(dt, oracle.minPostInterval(), type(uint16).max));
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

    // ---------------------------------------------------------------- audit fixes

    function test_reporterRateLimited() public {
        assertEq(oracle.minPostInterval(), 60);
        _post(40e18);
        vm.warp(block.timestamp + 59);
        vm.prank(reporter);
        vm.expectRevert(PriceOracle.TooSoon.selector);
        oracle.post(HYPE, 41e18);
        // the owner override is not rate limited (only same-second posts are refused)
        oracle.forcePost(HYPE, 41e18);
        vm.warp(block.timestamp + 60);
        _post(42e18);
    }

    function test_rateLimitBoundsHowFastAReporterCanWalkThePrice() public {
        // a compromised reporter posting at every allowed moment for 15 minutes, +10% each time
        _post(40e18);
        uint256 p = 40e18;
        for (uint256 i; i < 15; ++i) {
            vm.warp(block.timestamp + 60);
            p = (p * 11_000) / 10_000;
            _post(p);
        }
        // at most 1.1^15 (about 4.18x); without the interval one post per block was allowed
        (uint256 last,) = oracle.latest(HYPE);
        assertLt(last, (40e18 * 42) / 10);
        // a 16th post inside the same minute is refused
        vm.warp(block.timestamp + 1);
        vm.prank(reporter);
        vm.expectRevert(PriceOracle.TooSoon.selector);
        oracle.post(HYPE, (p * 11_000) / 10_000);
    }

    function test_setMinPostIntervalOnlyOwnerAndBounded() public {
        vm.prank(reporter);
        vm.expectRevert();
        oracle.setMinPostInterval(0);
        vm.expectRevert(bytes("interval"));
        oracle.setMinPostInterval(1 hours + 1);
        oracle.setMinPostInterval(5 minutes);
        assertEq(oracle.minPostInterval(), 5 minutes);
    }

    function test_disabledFeedCannotBeRead() public {
        _post(40e18);
        vm.warp(block.timestamp + 120);
        oracle.configureFeed(HYPE, 300, 1_000, false); // kill switch
        vm.expectRevert(abi.encodeWithSelector(PriceOracle.FeedDisabled.selector, HYPE));
        oracle.latest(HYPE);
        vm.expectRevert(abi.encodeWithSelector(PriceOracle.FeedDisabled.selector, HYPE));
        oracle.twap(HYPE, 60);
        vm.expectRevert(abi.encodeWithSelector(PriceOracle.FeedDisabled.selector, HYPE));
        oracle.conservative(HYPE, 60);
        oracle.configureFeed(HYPE, 300, 1_000, true);
        (uint256 p,) = oracle.latest(HYPE);
        assertEq(p, 40e18);
    }

    /// The binary search over the (wrapped) ring buffer agrees with a linear integration.
    /// forge-config: default.fuzz.runs = 200
    function testFuzz_twapMatchesLinearScan(uint256 seed, uint256 posts, uint256 window) public {
        oracle.configureFeed(HYPE, 1 days, 0, true);
        posts = bound(posts, 1, 600);
        uint256[] memory ts = new uint256[](posts);
        uint256[] memory ps = new uint256[](posts);
        for (uint256 i; i < posts; ++i) {
            vm.warp(block.timestamp + 60 + (uint256(keccak256(abi.encode(seed, i, "dt"))) % 600));
            uint256 p = 1e18 + (uint256(keccak256(abi.encode(seed, i))) % 100e18);
            _post(p);
            ts[i] = block.timestamp;
            ps[i] = p;
        }
        vm.warp(block.timestamp + 30);
        uint256 first = posts > 512 ? posts - 512 : 0;
        window = bound(window, 1, block.timestamp - ts[first]);
        uint256 from = block.timestamp - window;
        uint256 sum;
        for (uint256 i = first; i < posts; ++i) {
            uint256 start = ts[i] > from ? ts[i] : from;
            uint256 end = i + 1 < posts ? ts[i + 1] : block.timestamp;
            if (end > start) sum += ps[i] * (end - start);
        }
        assertEq(oracle.twap(HYPE, uint32(window)), sum / window);
        if (posts > 512) {
            vm.expectRevert(abi.encodeWithSelector(PriceOracle.WindowTooLong.selector, HYPE));
            oracle.twap(HYPE, uint32(block.timestamp - ts[first] + 1));
        }
    }
}
