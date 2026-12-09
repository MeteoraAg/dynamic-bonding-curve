# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Added endpoint `create_config2_with_transfer_hook` to support creating a base mint with a transfer hook and a transfer fee. The endpoint takes an optional `TransferFeeParameters` argument.
- Added operator endpoint `revoke_transfer_hook` to revoke a transfer hook program id and the transfer hook authority on a base mint. This keeps the pair tradeable when the transfer hook program blocks transfers, for example because it was closed. Swaps must still go through `swap2_with_transfer_hook` with no transfer hook accounts.
- Global circuit breaker, stored in the event authority (PDA `["__event_authority"]`), which also signs the event CPIs. Its `disabled_actions` bitmask disables groups of user endpoints (`ActionGroup`): `Swap`, `CreatePool`, `CreateConfig`, `ClaimFee`, `Withdraw`, `Migration` and `PartnerAndCreatorManagement`. A disabled endpoint fails with the new `ActionDisabled` error. Endpoints that only an admin or an operator can call are never disabled.
  - New operator endpoint `initialize_circuit_breaker`, which turns the event authority into a program account holding the circuit breaker with the given `disabled_actions` and emits the new `EvtInitializeCircuitBreaker` event. It fails with `InvalidInput` when `disabled_actions` is zero, because the operator can simply close the circuit breaker to enable every action, or when it sets a bit that is not an `ActionGroup`. It requires the new `OperatorPermission::CircuitBreaker`. Every action is enabled until `initialize_circuit_breaker` runs.
  - New operator endpoint `close_circuit_breaker`, which closes the circuit breaker, sends its rent to `rent_receiver` and emits the new `EvtCloseCircuitBreaker` event. Every action is then enabled until `initialize_circuit_breaker` runs again, and the event authority still signs the event CPIs. It requires `OperatorPermission::CircuitBreaker`. To change `disabled_actions`, the operator closes the circuit breaker and initializes it again, which can be done in one transaction.

### Changed

- Endpoint `initialize_virtual_pool_with_token2022_transfer_hook` now accepts a badged quote mint with a non-zero transfer fee or a live transfer fee config authority when the config is not a legacy config.
- Endpoints `create_config_with_transfer_hook` and `create_config2_with_transfer_hook` emit the new `EvtCreateConfig3WithTransferHook` alongside existing `EvtCreateConfigV2WithTransferHook`.
- Endpoint `claim_protocol_fee2` can now claim the protocol fee of a base token that has an active transfer hook. To do so, the caller passes the new optional `transfer_hook_accounts_info` argument after `max_amount`, and the transfer hook accounts of the base mint are passed as remaining accounts. The argument can be omitted from the instruction data, so existing callers keep working.
- Update to anchor 1.2.1 and solana 4.1.2
- Enabled Anchor's `legacy_idl` option so the legacy on-chain IDL can be kept up to date.
- Endpoint `close_operator_account` now accepts the whitelisted address of the operator account as `signer`, in addition to the admin.
- Clients should pass the access-registry `TokenBadge` (PDA `["token_badge", token_mint]` under `regUFehW9oycnaV2auYyfqyYjKG1W1uLNT7rtUeemQr`) to `create_config`, `create_config_with_transfer_hook`, `create_config2`, `create_config2_with_transfer_hook`, `initialize_virtual_pool_with_spl_token`, `initialize_virtual_pool_with_token2022` and `initialize_virtual_pool_with_token2022_transfer_hook`. The legacy DBC token badge is still accepted during the transition and will stop working once support for it is removed.
- Endpoints `swap`, `swap2`, `swap2_with_transfer_hook`, `initialize_virtual_pool_with_spl_token`, `initialize_virtual_pool_with_token2022`, `initialize_virtual_pool_with_token2022_transfer_hook`, `create_config`, `create_config_with_transfer_hook`, `create_config2`, `create_config2_with_transfer_hook`, `create_partner_metadata`, `claim_trading_fee`, `claim_trading_fee2`, `claim_creator_trading_fee`, `claim_creator_trading_fee2`, `claim_partner_pool_creation_fee`, `partner_withdraw_surplus`, `creator_withdraw_surplus`, `withdraw_leftover`, `withdraw_migration_fee`, `migration_meteora_damm_create_metadata`, `create_virtual_pool_metadata` and `transfer_pool_creator` check the circuit breaker, with no change to their accounts, and fail with `ActionDisabled` when their action group is disabled.
- Endpoint `migration_damm_v2` takes the DAMM v2 config as the new account `damm_v2_config` after `system_program`. The endpoint previously read the DAMM v2 config from the first remaining account, which is the same position, so the order of the accounts in a transaction is unchanged.
- Endpoints `create_locker`, `migrate_meteora_damm`, `migrate_meteora_damm_lock_lp_token`, `migrate_meteora_damm_claim_lp_token` and `migration_damm_v2` take the new optional accounts `event_authority` and `program` after their other accounts, and check the circuit breaker when `event_authority` is passed. When passed, `event_authority` must be the event authority and `program` must be the program ID, otherwise the endpoint fails with `ConstraintAddress`. These endpoints used to ignore extra accounts after their other accounts, so a client that passes other extra accounts now fails with `ConstraintAddress`.
- Endpoint `claim_protocol_fee2` checks the circuit breaker when the first two remaining accounts are the event authority and the program ID, in that order, before its other remaining accounts. When the first remaining account is the event authority and the second is missing or is not the program ID, the endpoint fails with `ConstraintAddress`. For any other remaining accounts, the endpoint skips the check and reads every remaining account as before.
- Note that passing `event_authority` and `program` to these six endpoints is optional in this version, so a client built before the circuit breaker keeps working without the check. A future version will require both accounts on these endpoints, so every client must update to pass them. The two accounts make the transaction larger. A `migrate_meteora_damm` transaction with both accounts and a compute unit limit instruction no longer fits in a legacy transaction, so it should be sent as a v1 transaction.

### Deprecated

- Deprecated `create_config_with_transfer_hook` endpoint in favour of `create_config2_with_transfer_hook`.
- Deprecated the `EvtCreateConfigV2WithTransferHook` event in favour of `EvtCreateConfig3WithTransferHook`.
- `create_token_badge` is deprecated in favour of creating the badge in the access-registry program.

### Removed

- Removed the `EvtCreateTokenBadge` event. It was only emitted by `create_token_badge`, which now always fails.

### Fixed

- Rust SDK: `quote_exact_out` now accounts for a referral fee.

### Security

### Breaking Changes

- Endpoint `create_config_with_transfer_hook` rejects the System Program as the `transfer_hook_program`. The System Program cannot act as a transfer hook, so every transfer of a base mint created from such a config failed. The endpoint now rejects the config when it is created, instead of letting it fail at the first transfer.
- On mainnet, the Squads multisig `3YyYuJDv6nxq94DLioHnh6dizBDy5vjhnbipUTNU4z6r` replaces the admin keys `5unTfT2kssBuNvHPY6LbJfJpLqEcdMxGYLWHwShaeTLi` and `DHLXnJdACTY83yKwnUkeoDjqi4QBbsYGa1v8tJL76ViX`. On devnet, the admin key `5unTfT2kssBuNvHPY6LbJfJpLqEcdMxGYLWHwShaeTLi` is removed, leaving `DHLXnJdACTY83yKwnUkeoDjqi4QBbsYGa1v8tJL76ViX` as the only admin. Admin endpoints signed by a removed key now fail.
- Endpoint `close_operator_account` requires `rent_receiver` to be the admin and returns `InvalidRentReceiver` otherwise. Previously any `rent_receiver` was accepted.
- `create_token_badge` now always fails with the new `DeprecatedEndpoint` error.
- Endpoints `create_config`, `create_config_with_transfer_hook`, `create_config2` and `create_config2_with_transfer_hook` reject a dynamic fee `reduction_factor` of 10,000 (100%) with `InvalidInput`: it must be in `[0, 9999]`. Previously 10,000 was accepted and kept the whole volatility on every decay, so the dynamic fee never decayed for as long as the pool was swapped at least once every `decay_period`.

## dynamic_bonding_curve [0.2.2] [PR #211](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/211)

### Added

- Added support for creating base mints with a transfer fee. The fee is configured per config through the optional `transfer_fee_parameters` argument in `create_config2`.
- Added support for quote mints with a non-zero transfer fee using a token badge through `create_config2`. Previously a token badge only allowed a zero transfer fee.
- Note that a token badge for a quote mint relies on trust in the management of that mint. As a limitation of this design, the badge does not restrict transfer fee changes. `migration_damm_v2` uses the fee of the current epoch and does not repeat the 1% price check, so a higher fee can reduce the migrated liquidity, add the undeposited base to the protocol migration fee, change the price, or block the migration.
- Added permissionless support for quote mints with a `TransferFeeConfig` whose fee is zero and whose transfer fee config authority is revoked.
- Added support for a zero `compounding_fee_bps` with `MigratedCollectFeeMode::Compounding` when migrating to DAMMv2.
- Added endpoint `create_config2` that takes the new optional `TransferFeeParameters` argument. Passing None creates a config with no base transfer fee. Passing Some always gives the base mint a TransferFeeConfig extension, so it requires the Token-2022 token type and is otherwise rejected with InvalidTokenType, including when the basis points are zero. It emits the new `EvtCreateConfig3` event and the `EvtCreateConfigV2` event. When there is a base transfer fee or the quote mint has a non-zero transfer fee or a live transfer fee config authority, the config is restricted to a constant token supply (fixed token supply and `pre_migration_token_supply` equals `post_migration_token_supply`), no locked vesting, `MigrationFeeOption::Customizable`, and `MigratedCollectFeeMode::Compounding`.
- Emit new events `EvtSwap3` and `EvtSwap3WithTransferHook` in swap endpoints. They report `included_transfer_fee_amount_in` and `excluded_transfer_fee_amount_out`.

### Changed

- Config creation now sets `PoolConfig.version` to 1. Configs with version 0 are legacy configs.
- Endpoints that transfer quote tokens (`claim_trading_fee`, `claim_trading_fee2`, `claim_creator_trading_fee`, `claim_creator_trading_fee2`, `claim_protocol_fee2`, `partner_withdraw_surplus`, `creator_withdraw_surplus`, `withdraw_migration_fee`, `migration_damm_v2`) no longer reject a non-zero transfer fee. Except a legacy config in `migration_damm_v2` which migrates through the original path, which does not account for transfer fees. So `migration_damm_v2` still rejects a non-zero quote transfer fee for a legacy config.
- Legacy `EvtSwap.params` reports the amounts including the transfer fee. `EvtSwap.params.amount_in` equals `EvtSwap3.included_transfer_fee_amount_in` in every swap mode. `EvtSwap.params.minimum_amount_out` equals `EvtSwap3.excluded_transfer_fee_amount_out` for `ExactOut` and `PartialFill`, and is the user's `minimum_amount_out` for `ExactIn`.
- Swap endpoints account for the transfer fee on either mint: the curve uses the amount received after the fee, `minimum_amount_out` is checked against the amount the user receives after the fee, and `maximum_amount_in` is checked against the amount the user pays before the fee.
- When there is a base transfer fee, or the quote mint has a non-zero transfer fee or a live transfer fee config authority, the endpoint `migration_damm_v2` deposits the transfer-fee-excluded amounts of both mints. Such a config always migrates in compounding mode, where the side with the smaller transfer fee is scaled down by the same ratio to keep the migration price. The initial liquidity of the migrated pool is reduced by the larger of the two transfer fees. The budget of the scaled-down side that is not deposited stays in the vault and is added to `protocol_migration_base_fee_amount` or `protocol_migration_quote_fee_amount`, claimable through `claim_protocol_fee2`. This transfer fee path is used for `PoolConfig.version` 1 only.
- When a transfer fee is involved, the endpoint `migration_damm_v2` makes a single transfer per mint. The whole migrated liquidity is deposited into the first position, and the second position is carved out of it with `split_position2`, which moves liquidity between positions without transferring tokens. Each mint therefore pays its transfer fee once instead of once per position so more of the budget reaches the migrated pool.
- For the compounding migrated fee mode, config creation validates the initial liquidity with the base transfer fee and the quote mint transfer fee of the current epoch applied. This approximates the amounts `migration_damm_v2` deposits.
- Endpoint `withdraw_leftover` requires the signature of `leftover_receiver` when the transfer fee on the leftover is non-zero. The endpoint stays permissionless when the transfer fee is zero.
- Endpoint `create_config` emits the new `EvtCreateConfig3` event in addition to `EvtCreateConfigV2`. Endpoint `create_config2` emits the same pair, so an indexer that follows only one of the two events sees every config from these two endpoints. Endpoint `create_config_with_transfer_hook` still emits only `EvtCreateConfigV2WithTransferHook`.

### Deprecated

- Deprecated `create_config` endpoint in favour of `create_config2`.
- Deprecated `EvtCreateConfigV2` event in favour of `EvtCreateConfig3`.

### Removed

- Removed the deprecated `EvtCreateConfig` event. The `create_config` endpoint no longer emits the event. Indexers must consume `EvtCreateConfigV2` or `EvtCreateConfig3`.

### Breaking Changes

- Endpoints `create_config` and `create_config_with_transfer_hook` reject a quote mint with a non-zero transfer fee or a live transfer fee config authority with the error `InvalidQuoteMint`, even with a token badge. A badged quote mint with a `TransferFeeConfig` extension and a zero fee was previously accepted by these endpoints. Such a quote mint is now only accepted by `create_config2`.
- Endpoints `create_config`, `create_config2`, `create_config_with_transfer_hook`, `initialize_virtual_pool_with_spl_token`, `initialize_virtual_pool_with_token2022` and `initialize_virtual_pool_with_token2022_transfer_hook` reject a quote mint that is not permissionless-supported and has no token badge with the error `InvalidQuoteMint`. Previously these endpoints returned `InvalidTokenBadge`, which is now returned only when the supplied token badge does not match the quote mint.
- Endpoints `create_config`, `create_config2` and `create_config_with_transfer_hook` reject a `Pubkey::default()` fee claimer with the error `InvalidFeeClaimer` when the token type is Token-2022 and `token_update_authority` is `PartnerUpdateAuthority` or `PartnerUpdateAndMintAuthority`. Previously such a config was created successfully with the `create_config` and `create_config_with_transfer_hook` endpoints, but every pool initialization from it failed, because Token-2022 rejects the `Pubkey::default()` as an authority.
- A base token transfer hook cannot be combined with a quote mint that has a non-zero transfer fee or a live transfer fee config authority. The endpoint `create_config_with_transfer_hook` rejects such a quote mint, and `create_config2` accepts it but does not take a transfer hook program.
- Endpoints `initialize_virtual_pool_with_spl_token`, `initialize_virtual_pool_with_token2022` and `initialize_virtual_pool_with_token2022_transfer_hook` reject a legacy config whose quote mint has a non-zero transfer fee or a live transfer fee config authority, with the error `InvalidQuoteMint`. A badged quote mint is still accepted for a legacy config as long as it carries neither: the restriction exists only to keep a legacy config, which was never validated against the transfer fee restrictions, off the transfer fee path.
- Endpoint `initialize_virtual_pool_with_token2022_transfer_hook` rejects a quote mint with a live transfer fee config authority, which was previously accepted with a token badge. A quote mint with a non-zero transfer fee was already rejected on this endpoint.
- Removed the deprecated `EvtCreateConfig` event. An indexer that consumes it must switch to `EvtCreateConfigV2` or `EvtCreateConfig3`.
- Rust SDK: `quote_exact_in`, `quote_exact_out`, and `quote_partial_fill` take new `current_epoch: u64`, `base_mint_transfer_fee_config: Option<&TransferFeeConfig>` and `quote_mint_transfer_fee_config: Option<&TransferFeeConfig>` parameters.
- Rust SDK: `quote_exact_in`, `quote_exact_out`, and `quote_partial_fill` return `SwapResultWithTransferFee` instead of `SwapResult2`. `SwapResultWithTransferFee` contains `swap_result: SwapResult2`, `included_transfer_fee_amount_in` and `excluded_transfer_fee_amount_out`.

## dynamic_bonding_curve [0.2.1] [PR #202](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/202)

### Added

- Added endpoints `create_token_badge` and `close_token_badge` for operators to whitelist quote mints with otherwise-unsupported token2022 extensions guarded by new `OperatorPermission::CreateTokenBadge` and `OperatorPermission::CloseTokenBadge`.
- Note that a token badge does not allow a non-zero transfer fee: the current and any scheduled `transfer_fee_basis_points` must be 0. Expired historical `older_transfer_fee` transfer fees are ignored. This is enforced with `QuoteMintHasNonZeroTransferFee` at token badge creation, at config/pool creation and on every endpoint that transfers quote tokens.
- Note that all DAMM v2 configs used by DBC have the `CreatePoolWithoutMintValidation` permission, so a pool with a quote mint that is not permissionless-supported by DAMM v2 can still migrate.

### Changed

- The endpoints `create_config`, `create_config_with_transfer_hook`, `initialize_virtual_pool_with_spl_token`, `initialize_virtual_pool_with_token2022` and `initialize_virtual_pool_with_token2022_transfer_hook` now take the `token_badge` account as a remaining account at index 0. Required when the quote mint is not permissionless-supported.

### Deprecated

- Deprecated `BaseFeeMode::RateLimiter`. New configs and new pools can no longer be created with `BaseFeeMode::RateLimiter`. Existing configs with `BaseFeeMode::RateLimiter` can no longer be used to create new pools. Existing pools with `BaseFeeMode::RateLimiter` are unaffected.
- Deprecated `MigrationOption::MeteoraDamm`. New configs and new pools can no longer be created with `MigrationOption::MeteoraDamm`. Existing configs with `MigrationOption::MeteoraDamm` can no longer be used to create new pools. Existing pools with `MigrationOption::MeteoraDamm` are unaffected and can still migrate to DAMM v1.

### Removed

- Removed deprecated endpoints `claim_protocol_fee` and `zap_protocol_fee`.

## dynamic_bonding_curve [0.2.0] [PR #193](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/193)

### Added

- Added an endpoint `claim_protocol_fee2` that requires `protocol_fee_authority` as the signer instead of an operator. Only one of the pool tokens can be claimed per instruction call.
- Added endpoint `create_config_with_transfer_hook` that creates a `ConfigWithTransferHook` account storing the transfer hook program alongside the pool config. Only valid for `token_type: Token2022`. The transfer hook program must be executable and cannot be the program itself.
- Added endpoint `initialize_virtual_pool_with_token2022_transfer_hook` for creating virtual pools with token-2022 base mints that have transfer hooks. The transfer hook program is sourced from the `ConfigWithTransferHook` account and the transfer hook authority is set to the `pool_authority`. The transfer hook program and authority is revoked after the last swap when the curve completes.
- Added endpoints with transfer hook support: `swap2_with_transfer_hook`, `claim_trading_fee2` and `claim_creator_trading_fee2`. These accept a `transfer_hook_accounts_info: TransferHookAccountsInfo` parameter for passing transfer hook extra accounts via remaining accounts. The original endpoints are unchanged for backwards compatibility with non-transfer-hook pools.
- Added `WithTransferHook` event variants for events consumed by external indexers to differentiate between transfer-hook and non-transfer-hook pool operations: `EvtInitializePoolWithTransferHook`, `EvtSwap2WithTransferHook`, `EvtCurveCompleteWithTransferHook`, `EvtCreateConfigV2WithTransferHook`.
- Re-enabled `TokenAuthorityOption::CreatorUpdateAndMintAuthority` and `TokenAuthorityOption::PartnerUpdateAndMintAuthority` for transfer-hook configs only. The mint authority is assigned to the creator or partner at pool initialization.

### Changed

- Update anchor to 1.0.2

### Deprecated

- Deprecated `claim_protocol_fee` and `zap_protocol_fee` endpoints in favour of using `claim_protocol_fee2` through the `protocol_fee` wrapper program.
- Deprecated `TokenAuthorityOption::CreatorUpdateAndMintAuthority` and `TokenAuthorityOption::PartnerUpdateAndMintAuthority` for non-transfer-hook configs.

### Removed

- Removed unused events: `EvtPartnerWithdrawMigrationFee` and `EvtClaimProtocolLiquidityMigrationFee`

### Breaking Changes

- `create_config` endpoint now rejects the configs with the following `token_update_authority`: `CreatorUpdateAndMintAuthority` and `PartnerUpdateAndMintAuthority`
- `initialize_virtual_pool_with_spl_token` and `initialize_virtual_pool_with_token2022` endpoints now reject configs whose `token_update_authority` is `CreatorUpdateAndMintAuthority` or `PartnerUpdateAndMintAuthority`. Existing configs on-chain that used these variants can no longer initialize new pools.
- For non-transfer-hook pools, `base_mint` mint authority can no longer be assigned to the creator or partner. It is always revoked at pool initialization. Transfer-hook pools may still assign mint authority to creator/partner.

## dynamic_bonding_curve [0.1.10] [PR #174](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/174)

### Added

- Add new endpoint `create_operator_account` and `close_operator_account` that allows admin to manage different operator accounts.
- Add new account `Operator`, that would stores `whitelisted_address` as well as their operational permissions
- Add new endpoint `zap_protocol_fee` that allow operator to claim protocol fees and zap out to SOL/USDC or other token in pool and send to treasury address
- Add support for damm-v2 Compounding `collect_fee_mode`. This can be enabled through the `create_config` endpoint by passing `migrated_pool_fee.collect_fee_mode: 2` and `compounding_fee_bps: 1-10_000` field in `ConfigParameters`

### Changed

- When migrate to damm-v2, instead of using external accounts for vesting, now we will use position itself, that would save 2 accounts for damm-v2 migration instruction.

### Removed

- Removed the `create_claim_protocol_fee_operator` endpoint in favor of `create_operator_account`, which can create an operator account configured with permissions, including claiming protocol fees.

## dynamic_bonding_curve [0.1.9] [PR #165](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/165)

### Added

- Added 2 new field `migrated_pool_base_fee_mode` and `MigratedPoolMarketCapFeeSchedulerParams` in `create_config` endpoint to allow user to create config with DAMM v2 migration with market cap fee scheduler.
- Added field `enable_first_swap_with_min_fee` in `create_config` endpoint to allow user to initialize pool and swap in single transaction without any anti sniper suite fee.

### Changed

- Endpoint `swap` and `swap2` require sysvar instruction account to be passed in remaining accounts if the config have `enable_first_swap_with_min_fee` as `true` to enjoy minimum swap fee. Else, it will charge normal fee.
- Standalize error code for quoting in swap exact in and swap exact out when bonding curve is not enough liquidity.
- Charge protocol migration fee upon migration. It take a cut from liquidity to be migrated to.

### Removed

- Remove endpoint `protocol_withdraw_surplus`, and merge surplus claiming to endpoint `claim_protocol_fee`
- Remove endpoint `claim_legacy_pool_creation_fee`, and merge `legacy_pool_creation_fee` to endpoint `claim_protocol_pool_creation_fee`

### Breaking Changes

- Add `fee_receiver` field to event `EvtPartnerClaimPoolCreationFee`.
- Endpoint `claim_protocol_fee` add new params `max_base_amount` and `max_quote_amount`
- Remove endpoint `protocol_withdraw_surplus`, surplus amount will be merged in endpoint `claim_protocol_fee`

## dynamic_bonding_curve [0.1.8] [PR #151](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/151)

### Added

- Add new endpoint `claim_partner_pool_creation_fee` to allow partners to withdraw the pool creation fee.
- Add new endpoint `claim_protocol_pool_creation_fee` to allow protocol to withdraw the pool creation fee.
- `PoolConfig` account now stores `creator_lp_vesting_info` and `partner_lp_vesting_info` fields. Only applicable to DAMM v2 migration option. It store vesting parameters required for `lock_position` cpi during DAMM v2 migration.

### Changed

- Allow partners to configure the `pool_creation_fee` when creating a config. The value is in SOL lamport, so when token creator create pool (throught endpoint `initialize_virtual_pool_with_spl_token` and `initialize_virtual_pool_with_token2022`), they would need to pay `pool_creation_fee` in SOL lamport. Later partner would be able to claim that fee (Meteora would take 10% from that fee)
- Allow partners to config `partner_lp_vesting_info` and `creator_lp_vesting_info` when creating config key that includes liquidity vesting information if pool is migrated to damm v2 later

### Removed

- Removed the legacy pool creation fee logic from the `initialize_virtual_pool_with_token2022` endpoint.
- Removed `protocol_fee_percentage` and `referral_fee_percentage` fields from `PoolFeesConfig` field from `PoolConfig` account. Will be using defined constant `PROTOCOL_FEE_PERCENTAGE` and `HOST_FEE_PERCENTAGE` as replacement.

### Breaking Changes

- Endpoints: `create_config`, `initialize_virtual_pool_with_spl_token` and `initialize_virtual_pool_with_token2022` will only allow config that has minimum 10% of locked liquidity in at least 1 day
- `migration_damm_v2` endpoint require `vesting` accounts for `first_position` and `second_position` if LP vesting was configured.

All breaking belows are related to admin/operator functions

- Remove endpoint `withdraw_lamports_from_pool_authority`
- Change endpoint `claim_pool_creation_fee` to new endpoint `claim_legacy_pool_creation_fee`
- Add new `payer` account in admin endpoint `create_claim_fee_operator`, that allow to payer to pay rent fee, instead of admin
- Add new accounts `signer` and `claim_fee_operator` in endpoint `protocol_withdraw_surplus`, move the endpoint to permissioned

## dynamic_bonding_curve [0.1.7] [PR #129](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/129)

### Changed

- A pool creation fee of 0.01 SOL will be charged if the pool `collect_fee_mode` is `CollectFeeMode::OutputToken` and `base_mint` is `token_2022` (endpoint: `initialize_virtual_pool_with_token2022`)
- Optimize SOL transferred to pool authority during migration by transferring only necessary needed amount. Implement flash rent in migration to damm and damm v2 as well as create locker that requires at least 1 SOL in `pool authority`
- Increase max migrate fee to 99%

### Added

- Adding new endpoint `claim_pool_creation_fee` to claim pool creation fee charged to treasury
- Adding new endpoint `withdraw_lamports_from_pool_authority` to withdraw excessive lamports to treasury

### Deprecated

- Endpoint `migration_damm_v2_create_metadata` and `migration_metadata` account, migrator doesn't need `migration_metadata` anymore in damm v2

### Fixed

- Using `saturating_sub` instead of `safe_sub` for `elapsed` calculation
- Rate limiter is not apply for swap2
- Validating base fee for rate limiter

### Breaking Changes

- Swap ExactIn and SwapExactOut won't take surplus for the last swap, instead of returning error if `pool.sqrt_price` is over `migration_sqrt_price`
- Changing min base fee from 1 bps (0.01%) to 25 bps (0.25%). Effected to endpoints: `create_config`, `initialize_virtual_pool_with_spl_token` and `initialize_virtual_pool_with_token2022`. Not able to work if min base fee less than 25 bps.

## dynamic_bonding_curve [0.1.6] [PR #119](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/119)

### Added

- Add new endpoint `swap2`, that includes 3 `swap_mode`: 0 (ExactIn), 1 (PartialFill) and 2 (ExactOut)
- Emit new event in 2 swap endpoints `EvtSwap2`, that includes more information about `quote_reserve_amount`, `migration_threshold` and `included_fee_input_amount`

## dynamic_bonding_curve [0.1.5] [PR #113](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/113)

### Added

- Allow more option for migration fee on Damm V2, and partner can config a customizable fee when token is migrated.
- Migrator needs to check the new value for `migration_fee_option`, if the value is 6 (Customizable), then need to use the new config key for DammV2 migration (A8gMrEPJkacWkcb3DGwtJwTe16HktSEfvwtuDh2MCtck)
- Emit new event when partner create a new config key, that includes more information: `EvtCreateConfigV2`

## dynamic_bonding_curve [0.1.4] [PR #100](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/100)

### Added

- Allow more options for token authority configuration: `PartnerUpdateAuthority`, `CreatorUpdateAndMintAuthority` and `PartnerUpdateAndMintAuthority`

## dynamic_bonding_curve [0.1.3] [PR #89](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/89)

### Added

- Allow partner to config another mode for base fee, called rate limiter. With the mode is enable, fee slope will increase if user buy with higher amount. The rate limiter mode is only available if collect fee mode is in quote token only, and when user buy token (not sell). Rate limiter doesn't allow user to send multiple swap instructions (or CPI) to the same pool in 1 transaction

### Changed

- In base fee, we rename: `reduction_factor` to `third_factor`, `period_frequency` to `second_factor`, `number_of_period` to `first_factor`.
- Add a new field `base_fee_mode` in base fee state, that indicates whether the base fee is fee scheduler or rate limiter

### Breaking Changes

- Update max fee to 99%
- In swap instruction, if rate limiter is enable, user need to submit `instruction_sysvar_account` in remaining account, otherwise transaction will be failed
- Quote function can be changed by rate limiter and updated max fee

## dynamic_bonding_curve [0.1.2] [PR #87](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/87)

### Added

- Add new endpoint `transfer_pool_creator` to allow pool creator to transfer to new creator
- When creating config, partner can specify the field `token_update_authority`. 0: creator can update token metadata, 1: creator can't update token metadata
- Allow partner to config migration fee, add new endpoint `withdraw_migration_fee`, so partner and creator can withdraw migration fee

### Changed

- Config state add a new field: `token_update_authority`, `migration_fee_percentage` and `creator_migration_fee_percentage`

## dynamic_bonding_curve [0.1.1] [PR #71](https://github.com/MeteoraAg/dynamic-bonding-curve/pull/71)

### Added

- Allow more migrated fee options (4% and 6%)
- Allow partner to specify `creator_trading_fee_percentage` when creating config key. Trading fee and surplus will be shared between partner and creator.
- Creator can claim trading fee and surplus through 2 endpoints: `claim_creator_trading_fee` and `creator_withdraw_surplus`

### Changed

- Rename `trading_base_fee` to `partner_base_fee` and `trading_quote_fee` to `partner_quote_fee` in VirtualPool state
- Add new field `creator_base_fee` and `creator_quote_fee` to track creator trading fee in VirtualPool state
