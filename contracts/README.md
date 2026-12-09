# Contracts (Elysium, chain 99901)

Our own contracts for the GPU cloud. Foundations used as-is: Elysium, Montra (token launch + creator fees), Hyperliquid (price source).

| Contract | Role |
|---|---|
| `PriceOracle` | Push oracle. Reporter bot posts Hyperliquid prices; ring buffer of 512 observations; `latest`, `twap(id, window)`, `conservative` = min(spot, TWAP); staleness + per-push deviation guard, and reporter posts on one feed at least `minPostInterval` apart (default 60 s, owner-set, at most 1 h) so the deviation guard bounds how fast a price can move. Disabling a feed also stops reads (kill switch). |
| `ComputeCredits` | Cashier. HYPE / USDC / project token deposits emit `Deposited` for the gateway ledger. Hourly `burnUsed` burns project tokens behind used credits; each `batchId` burns once. Refunds once per id, capped per asset per day. Withdrawals go only to the treasury. |
| `UsageReceipts` | Hourly write-once Merkle root of billed jobs; `verifyReceipt` proves a receipt (`verify` is a raw inclusion check of a precomputed leaf). |
| `HolderEarn` | Cumulative Merkle HYPE payouts to holders. Roots must be fully funded, `allocated` never decreases, and each root waits `rootDelay` so the owner can veto. Claims under a root never exceed its `allocated`. |
| `FeeSplitter` | Set as the Montra creator-fee recipient. `harvest()` claims from `LaunchHook` and splits HYPE between `HolderEarn` and the treasury (fixed bps). |
| `TokenStaking` | Stake for compute credit, tier and API perks. No owner. Unstaking waits a fixed cooldown (1 to 30 days, set at deploy). Collects the Montra holder rewards its balance earns and passes them to stakers by stake. Exits never depend on the reward call. Minimum stake of 1 token per account. |
| `BuybackBurner` | Holds HYPE set aside from profit. The keeper buys the token on its Montra pool through `LaunchRouter.swapExactIn` and burns everything bought in the same transaction. The minimum output comes from the oracle's TWAPs less `maxSlippageBps` (at most 10%), so a pumped pool makes the buy revert. Limits per call and per UTC day. The owner can only change limits and the keeper, or return HYPE to the treasury. |

## Deploying (after the token is live on Montra)

```sh
TOKEN=0x... OWNER=0x... TREASURY=0x... OPERATOR=0x... REPORTER=0x...   forge script script/Deploy.s.sol --rpc-url elysium --broadcast --private-key $DEPLOYER_KEY
```

It prints the addresses for the gateway's `.env`. Then:
1. From the creator wallet, call `updateRecipient(poolId, FEE_SPLITTER_ADDRESS)` on the token's hook, so creator fees reach the splitter.
2. From OWNER, call `acceptOwnership()` on the oracle, credits, receipts, earn and buyback contracts.

Roles: **owner** = treasury multisig; **operator / reporter / distributor** = hot keys with narrow powers. `Deploy.s.sol` uses the OPERATOR key as credits/receipts operator, HolderEarn distributor and buyback keeper (as the gateway expects) and REPORTER for the oracle.

```sh
forge build
forge test
```

Not audited. Get an external audit before mainnet funds.
