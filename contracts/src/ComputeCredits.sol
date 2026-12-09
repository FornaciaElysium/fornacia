// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ILaunchToken} from "./interfaces/IMontra.sol";

/// @title ComputeCredits
/// @notice On-chain cashier for compute credits on Elysium. Users pay in native HYPE or an
///         allowlisted ERC-20 (USDC, the project token). The gateway watches `Deposited` and
///         credits the off-chain ledger. Payments in the project token are held here and the
///         portion behind credits that were actually used is burned (`burnUsed`).
/// @dev Roles: owner = treasury multisig (config, withdrawals); operator = gateway hot key
///      (burn, refunds). The operator cannot move funds anywhere but back to payers, and its
///      refunds are capped per asset per day.
contract ComputeCredits is Ownable2Step, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    address public constant NATIVE = address(0);

    struct AssetConfig {
        bool enabled;
        uint128 minDeposit;
        uint128 dailyDepositCap; // total across all payers per UTC day, 0 = no cap
        uint128 dailyRefundCap; // operator refunds per UTC day
    }

    address public immutable projectToken; // Montra LaunchToken, burnable
    address public treasury;
    address public operator;

    mapping(address => AssetConfig) public assets;
    mapping(address => mapping(uint256 => uint256)) public depositedOnDay; // asset => day => amount
    mapping(address => mapping(uint256 => uint256)) public refundedOnDay; // asset => day => amount
    mapping(bytes32 => bool) public refundUsed;
    mapping(bytes32 => bool) public burnBatchUsed; // a resent burn batch must not burn twice
    uint256 public tokenHeldForCredits; // project-token balance that backs unburned credits
    uint256 public totalBurned;
    /// @notice Most project tokens the operator may burn per UTC day; 0 = no limit. Bounds what a
    ///         stolen operator key can destroy before the owner replaces it.
    uint256 public dailyBurnCap;
    mapping(uint256 => uint256) public burnedOnDay; // day => amount

    event Deposited(address indexed payer, address indexed asset, uint256 amount, bytes32 indexed account);
    event Refunded(bytes32 indexed refundId, address indexed to, address indexed asset, uint256 amount);
    event Burned(uint256 amount, bytes32 indexed batchId);
    event Withdrawn(address indexed asset, address indexed to, uint256 amount);
    event AssetConfigured(address indexed asset, AssetConfig config);
    event OperatorSet(address operator);
    event TreasurySet(address treasury);
    event DailyBurnCapSet(uint256 cap);

    error NotOperator();
    error AssetDisabled(address asset);
    error BelowMinimum();
    error DailyCapReached(address asset);
    error RefundReplay(bytes32 refundId);
    error BatchReplay(bytes32 batchId);
    error RefundCapReached(address asset);
    error InsufficientHeld();
    error TransferFailed();
    error ZeroAddress();
    error BurnCapReached();
    error RenounceDisabled();

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    constructor(address owner_, address treasury_, address operator_, address projectToken_) Ownable(owner_) {
        if (treasury_ == address(0) || projectToken_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        operator = operator_;
        projectToken = projectToken_;
    }

    // ------------------------------------------------------------------ payments

    /// @param account Opaque ledger account (e.g. keccak of the user id); 0 = credit msg.sender.
    function depositNative(bytes32 account) external payable whenNotPaused {
        _record(NATIVE, msg.value, account);
    }

    function depositToken(address asset, uint256 amount, bytes32 account) external whenNotPaused nonReentrant {
        if (asset == NATIVE || !assets[asset].enabled) revert AssetDisabled(asset);
        // measure the real amount received (fee-on-transfer safe)
        uint256 before = IERC20(asset).balanceOf(address(this));
        IERC20(asset).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(asset).balanceOf(address(this)) - before;
        _record(asset, received, account);
        if (asset == projectToken) tokenHeldForCredits += received;
    }

    /// @dev Plain HYPE transfers are credited to the sender.
    receive() external payable whenNotPaused {
        _record(NATIVE, msg.value, bytes32(0));
    }

    function _record(address asset, uint256 amount, bytes32 account) internal {
        AssetConfig memory c = assets[asset];
        if (!c.enabled) revert AssetDisabled(asset);
        if (amount == 0 || amount < c.minDeposit) revert BelowMinimum();
        if (c.dailyDepositCap != 0) {
            uint256 day = block.timestamp / 1 days;
            uint256 total = depositedOnDay[asset][day] + amount;
            if (total > c.dailyDepositCap) revert DailyCapReached(asset);
            depositedOnDay[asset][day] = total;
        }
        emit Deposited(msg.sender, asset, amount, account);
    }

    // ------------------------------------------------------------------ operator

    /// @notice Burn project tokens behind credits that were consumed. Run hourly by the gateway.
    ///         Each `batchId` burns once, so a batch the gateway resends (e.g. a slow first
    ///         transaction that is mined after all) cannot burn the same credits twice.
    function burnUsed(uint256 amount, bytes32 batchId) external onlyOperator nonReentrant {
        if (burnBatchUsed[batchId]) revert BatchReplay(batchId);
        burnBatchUsed[batchId] = true;
        if (amount > tokenHeldForCredits) revert InsufficientHeld();
        uint256 day = block.timestamp / 1 days;
        uint256 total = burnedOnDay[day] + amount;
        if (dailyBurnCap != 0 && total > dailyBurnCap) revert BurnCapReached();
        burnedOnDay[day] = total;
        tokenHeldForCredits -= amount;
        totalBurned += amount;
        ILaunchToken(projectToken).burn(amount);
        emit Burned(amount, batchId);
    }

    /// @notice Tokens that may still be burned today under the daily cap.
    function burnRoomToday() external view returns (uint256) {
        if (dailyBurnCap == 0) return type(uint256).max;
        uint256 used = burnedOnDay[block.timestamp / 1 days];
        return used >= dailyBurnCap ? 0 : dailyBurnCap - used;
    }

    /// @notice Refund unused credits. Each refundId can be paid once.
    function refund(bytes32 refundId, address to, address asset, uint256 amount) external onlyOperator nonReentrant {
        if (refundUsed[refundId]) revert RefundReplay(refundId);
        if (to == address(0)) revert ZeroAddress();
        refundUsed[refundId] = true;

        uint256 day = block.timestamp / 1 days;
        uint256 total = refundedOnDay[asset][day] + amount;
        if (total > assets[asset].dailyRefundCap) revert RefundCapReached(asset);
        refundedOnDay[asset][day] = total;

        if (asset == projectToken) {
            if (amount > tokenHeldForCredits) revert InsufficientHeld();
            tokenHeldForCredits -= amount;
        }
        _send(asset, to, amount);
        emit Refunded(refundId, to, asset, amount);
    }

    // ------------------------------------------------------------------ owner

    /// @notice Move revenue to the treasury. Project tokens that back unburned credits stay.
    function withdraw(address asset, uint256 amount) external onlyOwner nonReentrant {
        if (asset == projectToken) {
            uint256 free = IERC20(asset).balanceOf(address(this)) - tokenHeldForCredits;
            if (amount > free) revert InsufficientHeld();
        }
        _send(asset, treasury, amount);
        emit Withdrawn(asset, treasury, amount);
    }

    function configureAsset(address asset, AssetConfig calldata config) external onlyOwner {
        assets[asset] = config;
        emit AssetConfigured(asset, config);
    }

    function setOperator(address operator_) external onlyOwner {
        operator = operator_;
        emit OperatorSet(operator_);
    }

    function setTreasury(address treasury_) external onlyOwner {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    function setDailyBurnCap(uint256 cap) external onlyOwner {
        dailyBurnCap = cap;
        emit DailyBurnCapSet(cap);
    }

    /// @dev An owner-less cashier could never withdraw revenue or change limits again.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    function pause() external {
        if (msg.sender != owner() && msg.sender != operator) revert NotOperator();
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function _send(address asset, address to, uint256 amount) internal {
        if (asset == NATIVE) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(asset).safeTransfer(to, amount);
        }
    }
}
