#![allow(deprecated)]
use anchor_lang::prelude::*;

#[macro_use]
pub mod macros;

pub mod const_pda;
pub mod instructions;
pub use instructions::*;
pub mod constants;
pub mod error;
pub mod state;
pub use error::*;
pub use state::{circuit_breaker::ActionGroup, operator::OperatorPermission};
#[allow(deprecated)]
pub mod event;
pub mod utils;
pub use utils::*;
pub mod math;
pub use math::*;
pub mod access_control;
pub use access_control::*;
pub mod base_fee;
pub mod curve;
pub mod migration_handler;
pub mod tests;

pub mod params;

declare_id!("dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN");

#[allow(deprecated)]
#[program(legacy_idl)]
pub mod dynamic_bonding_curve {
    use super::*;

    #[access_control(is_admin(ctx.accounts.signer.key))]
    pub fn create_operator_account(
        ctx: Context<CreateOperatorAccountCtx>,
        permission: u128,
    ) -> Result<()> {
        instructions::handle_create_operator_account(ctx, permission)
    }

    #[access_control(is_admin_or_operator_self(&ctx.accounts.operator, ctx.accounts.signer.key))]
    pub fn close_operator_account(ctx: Context<CloseOperatorAccountCtx>) -> Result<()> {
        instructions::handle_close_operator_account(ctx)
    }

    #[access_control(is_admin(ctx.accounts.signer.key))]
    pub fn close_claim_protocol_fee_operator(
        ctx: Context<CloseClaimProtocolFeeOperatorCtx>,
    ) -> Result<()> {
        instructions::handle_close_claim_protocol_fee_operator(ctx)
    }

    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(is_valid_operator_role(&ctx.accounts.operator, ctx.accounts.signer.key, OperatorPermission::ClaimProtocolFee))]
    pub fn claim_protocol_pool_creation_fee(
        ctx: Context<ClaimProtocolPoolCreationFeeCtx>,
    ) -> Result<()> {
        instructions::handle_claim_protocol_pool_creation_fee(ctx)
    }

    #[deprecated(
        since = "0.2.3",
        note = "Use create_token_badge in the access-registry program instead"
    )]
    #[access_control(is_valid_operator_role(&ctx.accounts.operator, ctx.accounts.signer.key, OperatorPermission::CreateTokenBadge))]
    pub fn create_token_badge(ctx: Context<CreateTokenBadgeCtx>) -> Result<()> {
        instructions::handle_create_token_badge(ctx)
    }

    #[access_control(is_valid_operator_role(&ctx.accounts.operator, ctx.accounts.signer.key, OperatorPermission::CloseTokenBadge))]
    pub fn close_token_badge(ctx: Context<CloseTokenBadgeCtx>) -> Result<()> {
        instructions::handle_close_token_badge(ctx)
    }

    /// Accepts: TransferHookPool only.
    #[access_control(is_valid_operator_role(&ctx.accounts.operator, ctx.accounts.signer.key, OperatorPermission::RevokeTransferHook))]
    pub fn revoke_transfer_hook(ctx: Context<RevokeTransferHookCtx>) -> Result<()> {
        instructions::handle_revoke_transfer_hook(ctx)
    }

    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(check_optional_circuit_breaker(ctx.remaining_accounts, ActionGroup::ClaimFee))]
    pub fn claim_protocol_fee2<'info>(
        ctx: Context<'info, ClaimProtocolFee2Ctx<'info>>,
        max_amount: u64,
        transfer_hook_accounts_info: OptionalTransferHookAccountsInfo,
    ) -> Result<()> {
        instructions::handle_claim_protocol_fee2(ctx, max_amount, transfer_hook_accounts_info.0)
    }

    /// PARTNER FUNCTIONS ///
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::PartnerAndCreatorManagement))]
    pub fn create_partner_metadata(
        ctx: Context<CreatePartnerMetadataCtx>,
        metadata: CreatePartnerMetadataParameters,
    ) -> Result<()> {
        instructions::handle_create_partner_metadata(ctx, metadata)
    }

    #[deprecated(
        since = "0.2.2",
        note = "Use create_config2 instead. Will be removed in a future version"
    )]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::CreateConfig))]
    pub fn create_config<'info>(
        ctx: Context<'info, CreateConfigCtx<'info>>,
        config_parameters: ConfigParameters,
    ) -> Result<()> {
        instructions::handle_create_config(ctx, config_parameters)
    }

    #[deprecated(
        since = "0.2.3",
        note = "Use create_config2_with_transfer_hook instead. Will be removed in a future version"
    )]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::CreateConfig))]
    pub fn create_config_with_transfer_hook<'info>(
        ctx: Context<'info, CreateConfigWithTransferHookCtx<'info>>,
        config_parameters: ConfigParameters,
    ) -> Result<()> {
        instructions::handle_create_config_with_transfer_hook(ctx, config_parameters)
    }

    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::CreateConfig))]
    pub fn create_config2<'info>(
        ctx: Context<'info, CreateConfigCtx<'info>>,
        config_parameters: ConfigParameters,
        transfer_fee_parameters: Option<TransferFeeParameters>,
    ) -> Result<()> {
        instructions::handle_create_config2(ctx, config_parameters, transfer_fee_parameters)
    }

    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::CreateConfig))]
    pub fn create_config2_with_transfer_hook<'info>(
        ctx: Context<'info, CreateConfigWithTransferHookCtx<'info>>,
        config_parameters: ConfigParameters,
        transfer_fee_parameters: Option<TransferFeeParameters>,
    ) -> Result<()> {
        instructions::handle_create_config2_with_transfer_hook(
            ctx,
            config_parameters,
            transfer_fee_parameters,
        )
    }

    /// Accepts: VirtualPool only.
    #[access_control(is_partner_fee_claimer(&ctx.accounts.config, ctx.accounts.fee_claimer.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::ClaimFee))]
    pub fn claim_trading_fee<'info>(
        ctx: Context<'info, ClaimTradingFeesCtx<'info>>,
        max_amount_a: u64,
        max_amount_b: u64,
    ) -> Result<()> {
        instructions::handle_claim_trading_fee(ctx, max_amount_a, max_amount_b, None)
    }

    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(is_partner_fee_claimer(&ctx.accounts.config, ctx.accounts.fee_claimer.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::ClaimFee))]
    pub fn claim_trading_fee2<'info>(
        ctx: Context<'info, ClaimTradingFeesCtx<'info>>,
        max_amount_a: u64,
        max_amount_b: u64,
        transfer_hook_accounts_info: TransferHookAccountsInfo,
    ) -> Result<()> {
        instructions::handle_claim_trading_fee(
            ctx,
            max_amount_a,
            max_amount_b,
            Some(transfer_hook_accounts_info),
        )
    }

    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(is_partner_fee_claimer(&ctx.accounts.config, ctx.accounts.fee_claimer.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::ClaimFee))]
    pub fn claim_partner_pool_creation_fee(
        ctx: Context<ClaimPartnerPoolCreationFeeCtx>,
    ) -> Result<()> {
        instructions::handle_claim_partner_pool_creation_fee(ctx)
    }

    // withdraw surplus on quote token
    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(is_partner_fee_claimer(&ctx.accounts.config, ctx.accounts.fee_claimer.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Withdraw))]
    pub fn partner_withdraw_surplus(ctx: Context<PartnerWithdrawSurplusCtx>) -> Result<()> {
        instructions::handle_partner_withdraw_surplus(ctx)
    }

    /// POOL CREATOR FUNCTIONS ////
    /// Accepts: VirtualPool only.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::CreatePool))]
    pub fn initialize_virtual_pool_with_spl_token<'info>(
        ctx: Context<'info, InitializeVirtualPoolWithSplTokenCtx<'info>>,
        params: InitializePoolParameters,
    ) -> Result<()> {
        instructions::handle_initialize_virtual_pool_with_spl_token(ctx, params)
    }

    /// Accepts: VirtualPool only.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::CreatePool))]
    pub fn initialize_virtual_pool_with_token2022<'info>(
        ctx: Context<'info, InitializeVirtualPoolWithToken2022Ctx<'info>>,
        params: InitializePoolParameters,
    ) -> Result<()> {
        instructions::handle_initialize_virtual_pool_with_token2022(ctx, params)
    }

    /// Accepts: TransferHookPool only.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::CreatePool))]
    pub fn initialize_virtual_pool_with_token2022_transfer_hook<'info>(
        ctx: Context<'info, InitializeVirtualPoolWithToken2022TransferHookCtx<'info>>,
        params: InitializePoolParameters,
    ) -> Result<()> {
        instructions::handle_initialize_virtual_pool_with_token2022_transfer_hook(ctx, params)
    }

    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(is_pool_creator(&ctx.accounts.virtual_pool, ctx.accounts.creator.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::PartnerAndCreatorManagement))]
    pub fn create_virtual_pool_metadata(
        ctx: Context<CreateVirtualPoolMetadataCtx>,
        metadata: CreateVirtualPoolMetadataParameters,
    ) -> Result<()> {
        instructions::handle_create_virtual_pool_metadata(ctx, metadata)
    }

    /// Accepts: VirtualPool only.
    #[access_control(is_pool_creator(&ctx.accounts.pool, ctx.accounts.creator.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::ClaimFee))]
    pub fn claim_creator_trading_fee<'info>(
        ctx: Context<'info, ClaimCreatorTradingFeesCtx<'info>>,
        max_base_amount: u64,
        max_quote_amount: u64,
    ) -> Result<()> {
        instructions::handle_claim_creator_trading_fee(ctx, max_base_amount, max_quote_amount, None)
    }

    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(is_pool_creator(&ctx.accounts.pool, ctx.accounts.creator.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::ClaimFee))]
    pub fn claim_creator_trading_fee2<'info>(
        ctx: Context<'info, ClaimCreatorTradingFeesCtx<'info>>,
        max_base_amount: u64,
        max_quote_amount: u64,
        transfer_hook_accounts_info: TransferHookAccountsInfo,
    ) -> Result<()> {
        instructions::handle_claim_creator_trading_fee(
            ctx,
            max_base_amount,
            max_quote_amount,
            Some(transfer_hook_accounts_info),
        )
    }

    // withdraw surplus on quote token
    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(is_pool_creator(&ctx.accounts.virtual_pool, ctx.accounts.creator.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Withdraw))]
    pub fn creator_withdraw_surplus(ctx: Context<CreatorWithdrawSurplusCtx>) -> Result<()> {
        instructions::handle_creator_withdraw_surplus(ctx)
    }

    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(is_pool_creator(&ctx.accounts.virtual_pool, ctx.accounts.creator.key))]
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::PartnerAndCreatorManagement))]
    pub fn transfer_pool_creator<'info>(ctx: Context<'info, TransferPoolCreatorCtx>) -> Result<()> {
        instructions::handle_transfer_pool_creator(ctx)
    }

    /// BOTH partner and creator FUNCTIONS ///
    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Withdraw))]
    pub fn withdraw_migration_fee(ctx: Context<WithdrawMigrationFeeCtx>, flag: u8) -> Result<()> {
        instructions::handle_withdraw_migration_fee(ctx, flag)
    }

    /// TRADING BOTS FUNCTIONS ////
    /// Accepts: VirtualPool only.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Swap))]
    pub fn swap<'info>(ctx: Context<'info, SwapCtx<'info>>, params: SwapParameters) -> Result<()> {
        instructions::handle_swap_wrapper(
            ctx,
            SwapParameters2 {
                amount_0: params.amount_in,
                amount_1: params.minimum_amount_out,
                swap_mode: SwapMode::ExactIn.into(),
            },
        )
    }

    /// Accepts: VirtualPool only.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Swap))]
    pub fn swap2<'info>(
        ctx: Context<'info, SwapCtx<'info>>,
        params: SwapParameters2,
    ) -> Result<()> {
        instructions::handle_swap_wrapper(ctx, params)
    }

    /// Accepts: TransferHookPool only.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Swap))]
    pub fn swap2_with_transfer_hook<'info>(
        ctx: Context<'info, SwapWithTransferHookCtx<'info>>,
        params: SwapParameters2,
        transfer_hook_accounts_info: TransferHookAccountsInfo,
    ) -> Result<()> {
        instructions::handle_swap_with_transfer_hook_wrapper(
            ctx,
            params,
            transfer_hook_accounts_info,
        )
    }

    /// PERMISSIONLESS FUNCTIONS ///
    /// create locker
    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(check_optional_account_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Migration))]
    pub fn create_locker<'info>(ctx: Context<'info, CreateLockerCtx<'info>>) -> Result<()> {
        instructions::handle_create_locker(ctx)
    }

    // withdraw leftover on base token, can only call after pool is initialized
    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Withdraw))]
    pub fn withdraw_leftover<'info>(ctx: Context<'info, WithdrawLeftoverCtx<'info>>) -> Result<()> {
        instructions::handle_withdraw_leftover(ctx)
    }

    // migrate damm v1
    /// Accepts: VirtualPool only.
    #[access_control(check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Migration))]
    pub fn migration_meteora_damm_create_metadata<'info>(
        ctx: Context<'info, MigrationMeteoraDammCreateMetadataCtx<'info>>,
    ) -> Result<()> {
        instructions::handle_migration_meteora_damm_create_metadata(ctx)
    }

    /// Accepts: VirtualPool only.
    #[access_control(check_optional_account_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Migration))]
    pub fn migrate_meteora_damm<'info>(
        ctx: Context<'info, MigrateMeteoraDammCtx<'info>>,
    ) -> Result<()> {
        instructions::handle_migrate_meteora_damm(ctx)
    }

    /// Accepts: VirtualPool only.
    #[access_control(check_optional_account_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Migration))]
    pub fn migrate_meteora_damm_lock_lp_token<'info>(
        ctx: Context<'info, MigrateMeteoraDammLockLpTokenCtx<'info>>,
    ) -> Result<()> {
        instructions::handle_migrate_meteora_damm_lock_lp_token(ctx)
    }

    /// Accepts: VirtualPool only.
    #[access_control(check_optional_account_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Migration))]
    pub fn migrate_meteora_damm_claim_lp_token<'info>(
        ctx: Context<'info, MigrateMeteoraDammClaimLpTokenCtx<'info>>,
    ) -> Result<()> {
        instructions::handle_migrate_meteora_damm_claim_lp_token(ctx)
    }

    // migrate damm v2
    /// Accepts: VirtualPool or TransferHookPool.
    #[deprecated(
        since = "0.1.7",
        note = "It's unneeded. Will be removed in next release version"
    )]
    pub fn migration_damm_v2_create_metadata<'info>(
        ctx: Context<'info, MigrationDammV2CreateMetadataCtx<'info>>,
    ) -> Result<()> {
        instructions::handle_migration_damm_v2_create_metadata(ctx)
    }

    /// Accepts: VirtualPool or TransferHookPool.
    #[access_control(check_optional_account_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::Migration))]
    pub fn migration_damm_v2<'info>(ctx: Context<'info, MigrateDammV2Ctx<'info>>) -> Result<()> {
        instructions::handle_migrate_damm_v2(ctx)
    }

    #[access_control(is_valid_operator_role(&ctx.accounts.operator, ctx.accounts.signer.key, OperatorPermission::CircuitBreaker))]
    pub fn initialize_circuit_breaker(
        ctx: Context<InitializeCircuitBreakerCtx>,
        disabled_actions: u64,
    ) -> Result<()> {
        instructions::handle_initialize_circuit_breaker(ctx, disabled_actions)
    }

    #[access_control(is_valid_operator_role(&ctx.accounts.operator, ctx.accounts.signer.key, OperatorPermission::CircuitBreaker))]
    pub fn close_circuit_breaker(ctx: Context<CloseCircuitBreakerCtx>) -> Result<()> {
        instructions::handle_close_circuit_breaker(ctx)
    }
}
