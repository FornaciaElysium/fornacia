// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

/// @notice The part of a Montra LaunchToken this contract uses: holder rewards it earns as a holder.
interface IRewardToken {
    /// Pays this caller's earned holder rewards, in `rewardAsset()` (address(0) = native HYPE).
    function claimRewards() external returns (uint256);
    function rewardAsset() external view returns (address);
}

/// @title TokenStaking
/// @notice Stake the token to unlock platform perks (GPU Yield, tier, API capacity), which the
///         gateway reads from `staked`. Unstaking waits `cooldown` seconds, so perks cannot be
///         farmed by staking for a moment.
///
///         Montra pays every holder, this contract included, a share of its pool's fees. This
///         contract collects them and passes them on to stakers in proportion to their stake, so
///         staking never costs a holder those rewards.
/// @dev No owner and no admin functions: nobody can move staked tokens except their staker.
///      Withdrawals never depend on the reward call succeeding.
contract TokenStaking is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Unbonding {
        uint128 amount;
        uint64 readyAt;
    }

    uint256 private constant ACC = 1e36;
    /// Every non-zero stake is at least one whole token. This keeps `accPerShare` bounded: with a
    /// dust-sized total stake it could otherwise grow until later stakes overflow.
    uint256 public constant MIN_STAKE = 1e18;

    IERC20 public immutable token;
    address public immutable rewardAsset; // address(0) = native
    uint64 public immutable cooldown;

    mapping(address => uint256) public staked;
    uint256 public totalStaked;
    mapping(address => Unbonding) public unbonding;
    uint256 public totalUnbonding;

    // rewards
    uint256 public accPerShare; // reward per staked unit, scaled by 1e36
    uint256 public reserved; // reward-asset balance owed to stakers (accrued, not yet paid)
    mapping(address => uint256) public rewardDebt;
    mapping(address => uint256) public owed;

    event Staked(address indexed account, uint256 amount, uint256 newStake);
    event UnstakeRequested(address indexed account, uint256 amount, uint256 newStake, uint64 readyAt);
    event Restaked(address indexed account, uint256 amount, uint256 newStake);
    event Withdrawn(address indexed account, address to, uint256 amount);
    event RewardsAdded(uint256 amount);
    event RewardsClaimed(address indexed account, address to, uint256 amount);

    error ZeroAmount();
    error InsufficientStake();
    error NotReady(uint64 readyAt);
    error NothingToWithdraw();
    error TransferFailed();
    error BadCooldown();
    error BelowMinimum();
    error BadRewardAsset();

    constructor(IERC20 token_, uint64 cooldown_) {
        if (cooldown_ < 1 days || cooldown_ > 30 days) revert BadCooldown();
        token = token_;
        cooldown = cooldown_;
        rewardAsset = IRewardToken(address(token_)).rewardAsset();
        // the reward balance is read from this contract's holdings: if rewards were paid in the
        // staked token itself, staked principal would be shared out as rewards
        if (rewardAsset == address(token_)) revert BadRewardAsset();
    }

    /// Native rewards arrive here from the token's claim; anything else sent is shared with stakers.
    receive() external payable {}

    // ------------------------------------------------------------------ staking

    function stake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _sync();
        _settle(msg.sender);
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 got = token.balanceOf(address(this)) - before;
        staked[msg.sender] += got;
        if (staked[msg.sender] < MIN_STAKE) revert BelowMinimum();
        totalStaked += got;
        _resetDebt(msg.sender);
        emit Staked(msg.sender, got, staked[msg.sender]);
    }

    /// Stop staking `amount`; it can be withdrawn after `cooldown`. Adding to an existing
    /// unbonding restarts its timer.
    function requestUnstake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (amount > staked[msg.sender]) revert InsufficientStake();
        uint256 left = staked[msg.sender] - amount;
        if (left != 0 && left < MIN_STAKE) revert BelowMinimum();
        _sync();
        _settle(msg.sender);
        staked[msg.sender] -= amount;
        totalStaked -= amount;
        _resetDebt(msg.sender);
        Unbonding storage u = unbonding[msg.sender];
        u.amount += SafeCast.toUint128(amount);
        u.readyAt = uint64(block.timestamp) + cooldown;
        totalUnbonding += amount;
        emit UnstakeRequested(msg.sender, amount, staked[msg.sender], u.readyAt);
    }

    /// Put tokens that are unbonding back into the stake.
    function restake() external nonReentrant {
        Unbonding memory u = unbonding[msg.sender];
        if (u.amount == 0) revert NothingToWithdraw();
        _sync();
        _settle(msg.sender);
        delete unbonding[msg.sender];
        totalUnbonding -= u.amount;
        staked[msg.sender] += u.amount;
        totalStaked += u.amount;
        _resetDebt(msg.sender);
        emit Restaked(msg.sender, u.amount, staked[msg.sender]);
    }

    /// Withdraw tokens whose cooldown has passed. Makes no outside call except the transfer.
    function withdraw(address to) external nonReentrant {
        Unbonding memory u = unbonding[msg.sender];
        if (u.amount == 0) revert NothingToWithdraw();
        if (block.timestamp < u.readyAt) revert NotReady(u.readyAt);
        delete unbonding[msg.sender];
        totalUnbonding -= u.amount;
        token.safeTransfer(to, u.amount);
        emit Withdrawn(msg.sender, to, u.amount);
    }

    // ------------------------------------------------------------------ rewards

    /// Collect the contract's Montra holder rewards and share them out. Anyone may call it.
    function harvest() external nonReentrant {
        _sync();
    }

    function claimRewards(address to) external nonReentrant returns (uint256 amount) {
        _sync();
        _settle(msg.sender);
        _resetDebt(msg.sender);
        amount = owed[msg.sender];
        if (amount == 0) return 0;
        owed[msg.sender] = 0;
        if (amount > reserved) amount = reserved; // per-account rounding can exceed the pool by a few wei
        reserved -= amount;
        _pay(to, amount);
        emit RewardsClaimed(msg.sender, to, amount);
    }

    function pendingRewards(address account) external view returns (uint256) {
        uint256 acc = accPerShare;
        if (totalStaked > 0) {
            uint256 fresh = _rewardBalance() - reserved;
            acc += (fresh * ACC) / totalStaked;
        }
        return owed[account] + (staked[account] * acc) / ACC - rewardDebt[account];
    }

    // ------------------------------------------------------------------ internals

    /// Pull the token's rewards (best effort: a failing claim never blocks staking or exits),
    /// then spread any new reward-asset balance over current stakers.
    function _sync() internal {
        // Low-level call with no return data copied or decoded: a high-level try/catch would still
        // revert here if the token returned malformed data, and that would block requestUnstake.
        address t = address(token);
        bytes4 sel = IRewardToken.claimRewards.selector;
        assembly ("memory-safe") {
            mstore(0x00, sel)
            pop(call(gas(), t, 0, 0x00, 0x04, 0x00, 0x00))
        }
        if (totalStaked == 0) return; // held until there are stakers
        uint256 fresh = _rewardBalance() - reserved;
        if (fresh == 0) return;
        uint256 inc = (fresh * ACC) / totalStaked;
        if (inc == 0) return;
        accPerShare += inc;
        // reserve exactly what the increment can ever pay out; rounding dust stays for next time
        uint256 add = (inc * totalStaked) / ACC;
        reserved += add;
        emit RewardsAdded(add);
    }

    function _settle(address a) internal {
        uint256 accrued = (staked[a] * accPerShare) / ACC;
        uint256 debt = rewardDebt[a];
        if (accrued > debt) owed[a] += accrued - debt;
    }

    function _resetDebt(address a) internal {
        rewardDebt[a] = (staked[a] * accPerShare) / ACC;
    }

    function _rewardBalance() internal view returns (uint256) {
        if (rewardAsset == address(0)) return address(this).balance;
        return IERC20(rewardAsset).balanceOf(address(this));
    }

    function _pay(address to, uint256 amount) internal {
        if (rewardAsset == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(rewardAsset).safeTransfer(to, amount);
        }
    }
}
