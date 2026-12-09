// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title PriceOracle
/// @notice Push oracle for Elysium. Off-chain reporters post prices read from Hyperliquid
///         (Elysium has no HyperCore precompiles). Every feed keeps a ring buffer of
///         observations with a running price*time accumulator, so any window inside the
///         buffer can be turned into a time-weighted average price.
/// @dev Prices are 18-decimal fixed point (USD per 1 whole unit of the asset).
contract PriceOracle is Ownable2Step {
    uint256 public constant CARDINALITY = 512;
    uint256 internal constant BPS = 10_000;

    struct Observation {
        uint64 timestamp;
        uint192 price;
        uint256 cumulative; // sum(price * seconds) up to `timestamp`
    }

    struct Feed {
        uint32 maxAge; // seconds after which the latest price is stale
        uint16 maxDeviationBps; // max move per push vs previous price (0 = unlimited)
        uint16 index; // slot of the newest observation
        uint16 count; // filled slots, <= CARDINALITY
        bool enabled;
    }

    mapping(bytes32 => Feed) public feeds;
    mapping(bytes32 => Observation[CARDINALITY]) internal _obs;
    mapping(address => bool) public isReporter;
    /// Least time between two reporter posts on one feed. Without it the per-push deviation guard
    /// bounds nothing: a reporter could post every block and walk the price anywhere in a minute.
    uint32 public minPostInterval;

    event ReporterSet(address indexed reporter, bool allowed);
    event FeedConfigured(bytes32 indexed id, uint32 maxAge, uint16 maxDeviationBps, bool enabled);
    event PricePosted(bytes32 indexed id, uint256 price, uint256 timestamp);
    event MinPostIntervalSet(uint32 minPostInterval);

    error NotReporter();
    error FeedDisabled(bytes32 id);
    error BadPrice();
    error TooSoon();
    error Deviation(uint256 previous, uint256 next);
    error Stale(bytes32 id, uint256 age);
    error NoData(bytes32 id);
    error WindowTooLong(bytes32 id);
    error BadWindow();

    constructor(address owner_) Ownable(owner_) {
        _setMinPostInterval(1 minutes);
    }

    // ------------------------------------------------------------------ admin

    function setReporter(address reporter, bool allowed) external onlyOwner {
        isReporter[reporter] = allowed;
        emit ReporterSet(reporter, allowed);
    }

    function configureFeed(bytes32 id, uint32 maxAge, uint16 maxDeviationBps, bool enabled) external onlyOwner {
        require(maxAge > 0 && maxDeviationBps <= BPS, "config");
        Feed storage f = feeds[id];
        f.maxAge = maxAge;
        f.maxDeviationBps = maxDeviationBps;
        f.enabled = enabled;
        emit FeedConfigured(id, maxAge, maxDeviationBps, enabled);
    }

    /// @notice Least seconds between two reporter posts on the same feed (owner posts are exempt).
    function setMinPostInterval(uint32 interval) external onlyOwner {
        _setMinPostInterval(interval);
    }

    function _setMinPostInterval(uint32 interval) internal {
        require(interval <= 1 hours, "interval");
        minPostInterval = interval;
        emit MinPostIntervalSet(interval);
    }

    /// @notice Owner escape hatch: post a price without the deviation guard (e.g. after a real gap move).
    function forcePost(bytes32 id, uint256 price) external onlyOwner {
        _post(id, price, false);
    }

    // ------------------------------------------------------------------ reporting

    function post(bytes32 id, uint256 price) external {
        if (!isReporter[msg.sender]) revert NotReporter();
        _post(id, price, true);
    }

    function postMany(bytes32[] calldata ids, uint256[] calldata prices) external {
        if (!isReporter[msg.sender]) revert NotReporter();
        require(ids.length == prices.length, "length");
        for (uint256 i; i < ids.length; ++i) {
            _post(ids[i], prices[i], true);
        }
    }

    function _post(bytes32 id, uint256 price, bool guarded) internal {
        Feed storage f = feeds[id];
        if (!f.enabled) revert FeedDisabled(id);
        if (price == 0 || price > type(uint192).max) revert BadPrice();

        Observation[CARDINALITY] storage o = _obs[id];
        if (f.count == 0) {
            o[0] = Observation(uint64(block.timestamp), uint192(price), 0);
            f.count = 1;
            f.index = 0;
        } else {
            Observation memory last = o[f.index];
            if (block.timestamp == last.timestamp) revert TooSoon();
            if (guarded && block.timestamp < uint256(last.timestamp) + minPostInterval) revert TooSoon();
            if (guarded && f.maxDeviationBps != 0) {
                uint256 prev = last.price;
                uint256 diff = price > prev ? price - prev : prev - price;
                if (diff * BPS > prev * f.maxDeviationBps) revert Deviation(prev, price);
            }
            uint256 cumulative = last.cumulative + uint256(last.price) * (block.timestamp - last.timestamp);
            uint16 next = uint16((uint256(f.index) + 1) % CARDINALITY);
            o[next] = Observation(uint64(block.timestamp), uint192(price), cumulative);
            f.index = next;
            if (f.count < CARDINALITY) f.count++;
        }
        emit PricePosted(id, price, block.timestamp);
    }

    // ------------------------------------------------------------------ reads

    /// @notice Latest price; reverts if stale or if the owner has disabled the feed (kill switch).
    function latest(bytes32 id) public view returns (uint256 price, uint256 updatedAt) {
        Feed memory f = feeds[id];
        if (!f.enabled) revert FeedDisabled(id);
        if (f.count == 0) revert NoData(id);
        Observation memory last = _obs[id][f.index];
        uint256 age = block.timestamp - last.timestamp;
        if (age > f.maxAge) revert Stale(id, age);
        return (last.price, last.timestamp);
    }

    /// @notice Time-weighted average over the last `windowSec` seconds. Reverts if stale or if
    ///         the buffer does not reach back far enough.
    function twap(bytes32 id, uint32 windowSec) public view returns (uint256) {
        if (windowSec == 0) revert BadWindow();
        latest(id); // staleness check
        uint256 nowCum = _cumulativeAt(id, block.timestamp);
        uint256 thenCum = _cumulativeAt(id, block.timestamp - windowSec);
        return (nowCum - thenCum) / windowSec;
    }

    /// @notice Conservative price for selling credits against an asset: min(spot, TWAP).
    function conservative(bytes32 id, uint32 windowSec) external view returns (uint256) {
        (uint256 spot,) = latest(id);
        uint256 avg = twap(id, windowSec);
        return spot < avg ? spot : avg;
    }

    function observation(bytes32 id, uint256 back) external view returns (Observation memory) {
        Feed memory f = feeds[id];
        require(back < f.count, "range");
        return _obs[id][(uint256(f.index) + CARDINALITY - back) % CARDINALITY];
    }

    /// @dev Accumulator value at time `t`, interpolated from the newest observation at or before `t`.
    function _cumulativeAt(bytes32 id, uint256 t) internal view returns (uint256) {
        Feed memory f = feeds[id];
        Observation[CARDINALITY] storage o = _obs[id];
        uint256 oldestIdx = f.count < CARDINALITY ? 0 : (uint256(f.index) + 1) % CARDINALITY;
        if (t < o[oldestIdx].timestamp) revert WindowTooLong(id);

        // binary search over logical positions [0, count-1], 0 = oldest
        uint256 lo = 0;
        uint256 hi = uint256(f.count) - 1;
        while (lo < hi) {
            uint256 mid = (lo + hi + 1) / 2;
            if (o[(oldestIdx + mid) % CARDINALITY].timestamp <= t) lo = mid;
            else hi = mid - 1;
        }
        Observation memory ob = o[(oldestIdx + lo) % CARDINALITY];
        return ob.cumulative + uint256(ob.price) * (t - ob.timestamp);
    }

    error RenounceDisabled();

    /// @dev Without an owner feeds could never be disabled or fixed again.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }
}
