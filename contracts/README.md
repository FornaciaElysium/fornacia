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

## Deployed on Elysium (chain 99901)

| Contract | Address |
|---|---|
| $FORN token (Montra) | `0xd50e0fA0fBb08545a929f6F967Fb292a04860dbB` |
| PriceOracle | `0x580119C343e78215D7d3801FfC243C32B189ec44` |
| ComputeCredits | `0x6642f1E6Ee6A92F2db703309a8F4ee5D3F46D4e2` |
| UsageReceipts | `0x81D506799406e712E4118426Fb582c477D180043` |
| HolderEarn | `0xbf7b0E10e153D259E85E6FDaBFe52A179a3aD7fc` |
| FeeSplitter | `0xeF33695CEf33eBd1f1643AF4BDD13bceC846D040` |
| TokenStaking | `0xdACD96aF78AcbC10F3a061b9aD808F58cD3f4Af7` |
| BuybackBurner | `0x88b51E1c5b08204f784Fe1389bA6772681aE5577` |
| Treasury Safe (owner) | `0xc2958daE4A80786659B0E81aa2360B05e70d9121` |

Not audited yet.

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
