// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @title UsageReceipts
/// @notice Every hour the gateway builds a Merkle tree of that hour's billed jobs and seals the
///         root here. Roots are write-once, so anyone holding a receipt can prove it was billed
///         as recorded and the operator cannot rewrite history later.
/// @dev Leaf = keccak256(bytes.concat(keccak256(abi.encode(jobId, account, model, units, costMicroUsd, finishedAt)))).
///      The exact leaf schema is versioned off-chain; `verify` only checks inclusion.
contract UsageReceipts is Ownable2Step {
    struct Seal {
        bytes32 root;
        uint32 count;
        uint64 sealedAt;
    }

    /// @notice One billed job, as the gateway puts it in the hourly tree.
    struct Receipt {
        bytes32 jobId;
        address account;
        bytes32 model; // keccak256 of the model name
        uint256 units;
        uint256 costMicroUsd;
        uint64 finishedAt;
    }

    address public operator;
    mapping(uint256 => Seal) public seals; // hour index (unix / 3600) => seal
    uint256 public lastSealedHour;

    event Sealed(uint256 indexed hour, bytes32 root, uint32 count);
    event OperatorSet(address operator);

    error NotOperator();
    error AlreadySealed(uint256 hour);
    error HourNotOver(uint256 hour);
    error EmptyRoot();

    constructor(address owner_, address operator_) Ownable(owner_) {
        operator = operator_;
    }

    function setOperator(address operator_) external onlyOwner {
        operator = operator_;
        emit OperatorSet(operator_);
    }

    function seal(uint256 hour, bytes32 root, uint32 count) external {
        if (msg.sender != operator) revert NotOperator();
        if (hour >= block.timestamp / 1 hours) revert HourNotOver(hour);
        if (root == bytes32(0)) revert EmptyRoot();
        if (seals[hour].root != bytes32(0)) revert AlreadySealed(hour);
        seals[hour] = Seal(root, count, uint64(block.timestamp));
        if (hour > lastSealedHour) lastSealedHour = hour;
        emit Sealed(hour, root, count);
    }

    /// @notice Raw inclusion check of a precomputed `leaf`. It does not know what the leaf is: an
    ///         inner node of the tree also passes with a shorter proof. To prove a receipt, use
    ///         `verifyReceipt`, which hashes the receipt itself.
    function verify(uint256 hour, bytes32 leaf, bytes32[] calldata proof) external view returns (bool) {
        bytes32 root = seals[hour].root;
        return root != bytes32(0) && MerkleProof.verifyCalldata(proof, root, leaf);
    }

    /// @notice Proves that `r` was billed in `hour`. The leaf is double-hashed (OpenZeppelin
    ///         StandardMerkleTree), so it can never equal an inner node of the tree.
    function verifyReceipt(uint256 hour, Receipt calldata r, bytes32[] calldata proof) external view returns (bool) {
        bytes32 root = seals[hour].root;
        return root != bytes32(0) && MerkleProof.verifyCalldata(proof, root, receiptLeaf(r));
    }

    function receiptLeaf(Receipt calldata r) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(r.jobId, r.account, r.model, r.units, r.costMicroUsd, r.finishedAt))));
    }

    error RenounceDisabled();

    /// @dev Without an owner the operator could never be replaced again.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }
}
