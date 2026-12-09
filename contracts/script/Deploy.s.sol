// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PriceOracle} from "../src/PriceOracle.sol";
import {ComputeCredits} from "../src/ComputeCredits.sol";
import {UsageReceipts} from "../src/UsageReceipts.sol";
import {HolderEarn} from "../src/HolderEarn.sol";
import {FeeSplitter} from "../src/FeeSplitter.sol";
import {TokenStaking} from "../src/TokenStaking.sol";
import {BuybackBurner, ILaunchRouter, IBurnableLaunchToken} from "../src/BuybackBurner.sol";

/// @notice Deploys every contract once the token is live on Montra, configures them, and hands
///         ownership to OWNER (who must call acceptOwnership on each; until then the deployer owns them).
///
/// env: TOKEN (the launched token), OWNER and TREASURY (your wallets), OPERATOR and REPORTER (the
///      gateway's hot keys' addresses), optional USDC, MONTRA_ROUTER, HOLDER_BPS, EARN_ROOT_DELAY,
///      STAKE_COOLDOWN.
///
/// forge script script/Deploy.s.sol --rpc-url elysium --broadcast --private-key $DEPLOYER_KEY
contract Deploy is Script {
    struct Cfg {
        address token;
        address owner;
        address payable treasury;
        address operator;
        address reporter;
        address usdc;
        address router;
        uint16 holderBps;
        uint64 rootDelay;
        uint64 cooldown;
        address deployer; // the broadcasting key: owns everything until OWNER accepts
    }

    struct Deployed {
        PriceOracle oracle;
        ComputeCredits credits;
        UsageReceipts receipts;
        HolderEarn earn;
        FeeSplitter splitter;
        TokenStaking staking;
        BuybackBurner buyback;
    }

    bytes32 constant HYPE_FEED = keccak256(bytes("HYPE/USD"));
    bytes32 constant TOKEN_FEED = keccak256(bytes("TOKEN/USD"));

    function _cfg() internal view returns (Cfg memory c) {
        c.token = vm.envAddress("TOKEN");
        c.owner = vm.envAddress("OWNER");
        c.treasury = payable(vm.envAddress("TREASURY"));
        c.operator = vm.envAddress("OPERATOR");
        c.reporter = vm.envAddress("REPORTER");
        c.usdc = vm.envOr("USDC", address(0));
        c.router = vm.envOr("MONTRA_ROUTER", address(0xc6E9a8E1a99023B67067B8A3605403b8d7B3A157));
        c.holderBps = uint16(vm.envOr("HOLDER_BPS", uint256(5_000))); // creator fees: half to holders
        c.rootDelay = uint64(vm.envOr("EARN_ROOT_DELAY", uint256(6 hours)));
        c.cooldown = uint64(vm.envOr("STAKE_COOLDOWN", uint256(7 days)));
        // transferOwnership(address(0)) would silently leave the deployer key as owner; a zero
        // treasury would make every treasury payment burn HYPE; zero hot keys leave roles unset
        require(c.token != address(0) && c.owner != address(0) && c.treasury != address(0), "zero TOKEN/OWNER/TREASURY");
        require(c.operator != address(0) && c.reporter != address(0), "zero OPERATOR/REPORTER");
        require(c.router != address(0), "zero MONTRA_ROUTER");
    }

    function run() external returns (Deployed memory d) {
        Cfg memory c = _cfg();
        vm.startBroadcast();
        (, c.deployer,) = vm.readCallers();
        PriceOracle oracle = _oracle(c);
        ComputeCredits credits = _credits(c);
        UsageReceipts receipts = new UsageReceipts(c.deployer, c.operator);
        HolderEarn earn = new HolderEarn(c.deployer, c.operator, c.rootDelay);
        FeeSplitter splitter = new FeeSplitter(
            IBurnableLaunchToken(c.token).hook(), IBurnableLaunchToken(c.token).poolId(), payable(address(earn)), c.treasury, c.holderBps
        );
        TokenStaking staking = new TokenStaking(IERC20(c.token), c.cooldown);
        BuybackBurner buyback = new BuybackBurner(
            c.deployer, IBurnableLaunchToken(c.token), ILaunchRouter(c.router), oracle, HYPE_FEED, TOKEN_FEED, c.treasury, c.operator
        );

        // hand over (Ownable2Step: OWNER must accept each)
        oracle.transferOwnership(c.owner);
        credits.transferOwnership(c.owner);
        receipts.transferOwnership(c.owner);
        earn.transferOwnership(c.owner);
        buyback.transferOwnership(c.owner);
        vm.stopBroadcast();
        d = Deployed(oracle, credits, receipts, earn, splitter, staking, buyback);

        console2.log("ORACLE_ADDRESS=%s", address(oracle));
        console2.log("CREDITS_ADDRESS=%s", address(credits));
        console2.log("RECEIPTS_ADDRESS=%s", address(receipts));
        console2.log("HOLDER_EARN_ADDRESS=%s", address(earn));
        console2.log("FEE_SPLITTER_ADDRESS=%s", address(splitter));
        console2.log("STAKING_ADDRESS=%s", address(staking));
        console2.log("BUYBACK_ADDRESS=%s", address(buyback));
        console2.log("Next: from the creator wallet call hook.updateRecipient(poolId, FEE_SPLITTER_ADDRESS);");
        console2.log("      from OWNER call acceptOwnership() on oracle, credits, receipts, earn and buyback.");
    }

    function _oracle(Cfg memory c) internal returns (PriceOracle oracle) {
        oracle = new PriceOracle(c.deployer);
        oracle.setReporter(c.reporter, true);
        oracle.configureFeed(HYPE_FEED, 30 minutes, 2_000, true); // 20% max move per post
        oracle.configureFeed(TOKEN_FEED, 30 minutes, 5_000, true); // launch tokens move fast
    }

    function _credits(Cfg memory c) internal returns (ComputeCredits credits) {
        credits = new ComputeCredits(c.deployer, c.treasury, c.operator, c.token);
        credits.configureAsset(address(0), ComputeCredits.AssetConfig(true, 0.01 ether, 0, 50 ether)); // HYPE
        credits.configureAsset(c.token, ComputeCredits.AssetConfig(true, 1 ether, 0, 0)); // project token
        if (c.usdc != address(0)) credits.configureAsset(c.usdc, ComputeCredits.AssetConfig(true, 1e6, 0, 2_000e6));
        // A stolen operator key can burn at most 1% of the supply per day before the owner replaces it.
        uint256 burnCap = IERC20(c.token).totalSupply() / 100;
        require(burnCap > 0, "token supply too small for a burn cap"); // 0 would mean no limit
        credits.setDailyBurnCap(burnCap);
    }
}
