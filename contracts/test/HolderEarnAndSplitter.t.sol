// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {HolderEarn} from "../src/HolderEarn.sol";
import {FeeSplitter} from "../src/FeeSplitter.sol";
import {UsageReceipts} from "../src/UsageReceipts.sol";
import {MockLaunchHook} from "./mocks/Mocks.sol";

contract HolderEarnTest is Test {
    HolderEarn earn;
    address distributor = address(0xD15);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        vm.warp(1_000_000);
        earn = new HolderEarn(address(this), distributor, 1 hours);
    }

    function _leaf(address a, uint256 amt) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(a, amt))));
    }

    function _pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encodePacked(a, b)) : keccak256(abi.encodePacked(b, a));
    }

    function _proof(bytes32 p) internal pure returns (bytes32[] memory proof) {
        proof = new bytes32[](1);
        proof[0] = p;
    }

    function _propose(uint64 epoch, uint256 aAmt, uint256 bAmt) internal returns (bytes32 la, bytes32 lb) {
        la = _leaf(alice, aAmt);
        lb = _leaf(bob, bAmt);
        vm.prank(distributor);
        earn.proposeRoot(epoch, _pair(la, lb), uint128(aAmt + bAmt));
    }

    function test_underfundedRejected() public {
        vm.prank(distributor);
        vm.expectRevert(abi.encodeWithSelector(HolderEarn.Underfunded.selector, 1 ether, 0));
        earn.proposeRoot(1, bytes32(uint256(1)), 1 ether);
    }

    function test_fullFlow_cumulativeClaims() public {
        vm.deal(address(this), 10 ether);
        (bool ok,) = address(earn).call{value: 3 ether}("");
        assertTrue(ok);

        (, bytes32 lb) = _propose(1, 2 ether, 1 ether);
        // not live yet
        vm.expectRevert(HolderEarn.InvalidProof.selector);
        earn.claim(alice, 2 ether, _proof(lb));

        vm.warp(block.timestamp + 1 hours);
        earn.claim(alice, 2 ether, _proof(lb)); // anyone can trigger, paid to alice
        assertEq(alice.balance, 2 ether);
        vm.expectRevert(HolderEarn.NothingToClaim.selector);
        earn.claim(alice, 2 ether, _proof(lb));

        // epoch 2: +1 HYPE each, cumulative 3 / 2
        (ok,) = address(earn).call{value: 2 ether}("");
        (bytes32 la2, bytes32 lb2) = _propose(2, 3 ether, 2 ether);
        vm.warp(block.timestamp + 1 hours);
        earn.claim(alice, 3 ether, _proof(lb2));
        earn.claim(bob, 2 ether, _proof(la2));
        assertEq(alice.balance, 3 ether);
        assertEq(bob.balance, 2 ether);
        assertEq(address(earn).balance, 0);
        assertEq(earn.surplus(), 0);
    }

    function test_allocationCannotDecrease() public {
        vm.deal(address(earn), 5 ether);
        _propose(1, 2 ether, 2 ether);
        vm.prank(distributor);
        vm.expectRevert(HolderEarn.AllocationDecreased.selector);
        earn.proposeRoot(2, bytes32(uint256(9)), 3 ether);
        vm.prank(distributor);
        vm.expectRevert(HolderEarn.EpochNotIncreasing.selector);
        earn.proposeRoot(1, bytes32(uint256(9)), 5 ether);
    }

    function test_ownerVeto() public {
        vm.deal(address(earn), 3 ether);
        (, bytes32 lb) = _propose(1, 2 ether, 1 ether);
        earn.vetoPending();
        vm.warp(block.timestamp + 2 hours);
        vm.expectRevert(HolderEarn.InvalidProof.selector);
        earn.claim(alice, 2 ether, _proof(lb));
    }

    function test_surplus() public {
        vm.deal(address(earn), 5 ether);
        _propose(1, 2 ether, 1 ether);
        assertEq(earn.surplus(), 2 ether);
    }
}

contract FeeSplitterTest is Test {
    MockLaunchHook hook;
    FeeSplitter splitter;
    bytes32 constant POOL = keccak256("pool");
    address payable earn = payable(address(0xEA2));
    address payable treasury = payable(address(0x7EA));

    function setUp() public {
        hook = new MockLaunchHook();
        splitter = new FeeSplitter(address(hook), POOL, earn, treasury, 5_000);
    }

    function test_harvestSplits() public {
        hook.accrue{value: 10 ether}(POOL, address(splitter));
        (uint256 h, uint256 t) = splitter.harvest();
        assertEq(h, 5 ether);
        assertEq(t, 5 ether);
        assertEq(earn.balance, 5 ether);
        assertEq(treasury.balance, 5 ether);
        assertEq(hook.pendingCreator(POOL), 0);
    }

    function test_harvestOddAmountAndDirectHype() public {
        hook.accrue{value: 3}(POOL, address(splitter));
        (bool ok,) = address(splitter).call{value: 2}("");
        assertTrue(ok);
        (uint256 h, uint256 t) = splitter.harvest();
        assertEq(h + t, 5);
        assertEq(h, 2);
    }

    function test_harvestNothing() public {
        (uint256 h, uint256 t) = splitter.harvest();
        assertEq(h + t, 0);
    }
}

contract UsageReceiptsTest is Test {
    UsageReceipts receipts;
    address operator = address(0x0FE);

    function setUp() public {
        vm.warp(100 hours + 5);
        receipts = new UsageReceipts(address(this), operator);
    }

    function test_sealWriteOnceAndVerify() public {
        bytes32 leafA = keccak256(bytes.concat(keccak256("jobA")));
        bytes32 leafB = keccak256(bytes.concat(keccak256("jobB")));
        bytes32 root = leafA < leafB ? keccak256(abi.encodePacked(leafA, leafB)) : keccak256(abi.encodePacked(leafB, leafA));
        vm.prank(operator);
        receipts.seal(99, root, 2);
        bytes32[] memory proof = new bytes32[](1);
        proof[0] = leafB;
        assertTrue(receipts.verify(99, leafA, proof));
        assertFalse(receipts.verify(98, leafA, proof));

        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(UsageReceipts.AlreadySealed.selector, 99));
        receipts.seal(99, root, 2);
    }

    function test_cannotSealCurrentHour() public {
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(UsageReceipts.HourNotOver.selector, 100));
        receipts.seal(100, bytes32(uint256(1)), 1);
    }
}
