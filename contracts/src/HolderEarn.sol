// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title HolderEarn
/// @notice Pays HYPE to token holders from cumulative Merkle allocations. Off-chain, each epoch
///         the distributor snapshots balances, adds every holder's share of the new HYPE to
///         their running total, and publishes a root of (account, cumulativeAmount).
///         A holder claims `cumulative - alreadyClaimed` with the latest root.
/// @dev Safety rules:
///      - `allocated` (sum of all cumulative amounts) never decreases.
///      - A root is accepted only if the contract holds enough HYPE to pay every allocation.
///      - New roots wait `rootDelay` seconds before going live; the owner can veto in that window.
contract HolderEarn is Ownable2Step, ReentrancyGuard {
    struct Root {
        bytes32 root;
        uint128 allocated;
        uint64 epoch;
    }

    address public distributor;
    uint64 public immutable rootDelay;

    Root public active;
    Root public pending;
    uint64 public pendingLiveAt; // 0 = nothing pending

    mapping(address => uint256) public claimed;
    uint256 public totalClaimed;

    event Funded(address indexed from, uint256 amount);
    event RootProposed(uint64 indexed epoch, bytes32 root, uint256 allocated, uint64 liveAt);
    event RootActivated(uint64 indexed epoch, bytes32 root, uint256 allocated);
    event RootVetoed(uint64 indexed epoch, bytes32 root);
    event Claimed(address indexed account, uint256 amount, uint256 cumulative);
    event DistributorSet(address distributor);

    error NotDistributor();
    error EpochNotIncreasing();
    error AllocationDecreased();
    error Underfunded(uint256 needed, uint256 available);
    error InvalidProof();
    error NothingToClaim();
    error ExceedsAllocation(uint256 totalClaimed, uint256 allocated);
    error TransferFailed();

    constructor(address owner_, address distributor_, uint64 rootDelay_) Ownable(owner_) {
        distributor = distributor_;
        rootDelay = rootDelay_;
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    // ------------------------------------------------------------------ roots

    function proposeRoot(uint64 epoch, bytes32 root, uint128 allocated) external {
        if (msg.sender != distributor) revert NotDistributor();
        _promote();
        Root memory base = pendingLiveAt != 0 ? pending : active;
        if (epoch <= base.epoch) revert EpochNotIncreasing();
        if (allocated < base.allocated) revert AllocationDecreased();
        uint256 available = address(this).balance + totalClaimed;
        if (allocated > available) revert Underfunded(allocated, available);

        pending = Root(root, allocated, epoch);
        pendingLiveAt = uint64(block.timestamp) + rootDelay;
        emit RootProposed(epoch, root, allocated, pendingLiveAt);
        if (rootDelay == 0) _promote();
    }

    function vetoPending() external onlyOwner {
        require(pendingLiveAt != 0 && block.timestamp < pendingLiveAt, "none");
        emit RootVetoed(pending.epoch, pending.root);
        delete pending;
        pendingLiveAt = 0;
    }

    function activate() external {
        _promote();
    }

    function _promote() internal {
        if (pendingLiveAt != 0 && block.timestamp >= pendingLiveAt) {
            active = pending;
            delete pending;
            pendingLiveAt = 0;
            emit RootActivated(active.epoch, active.root, active.allocated);
        }
    }

    // ------------------------------------------------------------------ claims

    /// @notice Anyone may trigger a claim; HYPE always goes to `account`.
    function claim(address account, uint256 cumulative, bytes32[] calldata proof) external nonReentrant {
        _promote();
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(account, cumulative))));
        if (!MerkleProof.verifyCalldata(proof, active.root, leaf)) revert InvalidProof();
        uint256 already = claimed[account];
        if (cumulative <= already) revert NothingToClaim();
        uint256 amount = cumulative - already;
        claimed[account] = cumulative;
        totalClaimed += amount;
        // A root's leaves must sum to at most its `allocated`. If a bad root over-allocates, claims
        // stop at the declared amount instead of spending HYPE that later epochs are owed.
        if (totalClaimed > active.allocated) revert ExceedsAllocation(totalClaimed, active.allocated);
        (bool ok,) = account.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Claimed(account, amount, cumulative);
    }

    // ------------------------------------------------------------------ views

    /// @notice HYPE held beyond what the live (or pending) allocation needs; next epoch can allocate it.
    function surplus() external view returns (uint256) {
        uint256 committed = pendingLiveAt != 0 ? pending.allocated : active.allocated;
        uint256 total = address(this).balance + totalClaimed;
        return total > committed ? total - committed : 0;
    }

    function setDistributor(address distributor_) external onlyOwner {
        distributor = distributor_;
        emit DistributorSet(distributor_);
    }

    error RenounceDisabled();

    /// @dev Without an owner no one could veto a bad root or change the distributor again.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }
}
