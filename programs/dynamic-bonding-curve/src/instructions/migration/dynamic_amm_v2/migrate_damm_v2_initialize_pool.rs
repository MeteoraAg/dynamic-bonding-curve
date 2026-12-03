use anchor_lang::prelude::*;

use crate::damm_v2_utils::BaseFeeMode as DammV2BaseFeeMode;
use crate::token::{
    calculate_transfer_fee_excluded_amount, get_epoch_transfer_fee,
    has_transfer_fee_or_config_authority, ZeroTransferFee,
};
use crate::{
    activation_handler::ActivationType,
    const_pda::{self, pool_authority::BUMP},
    constants::{MAX_SQRT_PRICE, MIN_SQRT_PRICE},
    cpi_checker::cpi_with_account_lamport_and_owner_checking,
    flash_rent,
    migration_handler::{
        self, get_migration_handler, CompoundingLiquidity, InitialPoolInformation, MigrationHandler,
    },
    params::fee_parameters::to_bps,
    remaining_accounts::strip_leading_event_cpi_accounts,
    safe_math::{SafeCast, SafeMath},
    state::{
        LiquidityDistribution, LiquidityDistributionItem, MigrationFeeOption, MigrationOption,
        MigrationProgress, PoolConfig, PoolState, TransferFeeRestrictions,
    },
    u128x128_math::Rounding,
    utils_math::safe_mul_div_cast_u128,
    ConfigAccountLoader, PoolAccountLoader, PoolError,
};
use anchor_spl::{
    token_2022::{
        set_authority,
        spl_token_2022::{extension::transfer_fee::TransferFee, instruction::AuthorityType},
        SetAuthority,
    },
    token_interface::{transfer_fee_set, TokenAccount, TokenInterface, TransferFeeSetTransferFee},
};
use damm_v2::{
    accounts::PodAlignedFeeTimeScheduler,
    constants::SPLIT_POSITION_DENOMINATOR,
    types::{
        AddLiquidityParameters, InitializeCustomizablePoolParameters, InitializePoolParameters,
    },
};
use migration_handler::MigratedCollectFeeMode;

#[derive(Accounts)]
pub struct MigrateDammV2Ctx<'info> {
    /// CHECK: pool account
    #[account(mut)]
    pub virtual_pool: UncheckedAccount<'info>,

    /// CHECK: Deprecated. Unused anymore.
    #[allow(deprecated)]
    #[deprecated]
    pub migration_metadata: UncheckedAccount<'info>,

    /// CHECK: config account
    pub config: UncheckedAccount<'info>,

    /// CHECK: pool authority
    #[account(
        mut,
        address = const_pda::pool_authority::ID,
    )]
    pub pool_authority: UncheckedAccount<'info>,

    /// CHECK: pool
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,

    /// CHECK: position nft mint for partner
    #[account(mut)]
    pub first_position_nft_mint: Signer<'info>,

    /// CHECK: position nft account for partner
    #[account(mut)]
    pub first_position_nft_account: UncheckedAccount<'info>,

    /// CHECK:
    #[account(mut)]
    pub first_position: UncheckedAccount<'info>,

    /// CHECK: position nft mint for owner
    #[account(mut, constraint = first_position_nft_mint.key().ne(&second_position_nft_mint.key()))]
    pub second_position_nft_mint: Option<Signer<'info>>,

    /// CHECK: position nft account for owner
    #[account(mut)]
    pub second_position_nft_account: Option<UncheckedAccount<'info>>,

    /// CHECK:
    #[account(mut)]
    pub second_position: Option<UncheckedAccount<'info>>,

    /// CHECK: damm pool authority
    pub damm_pool_authority: UncheckedAccount<'info>,

    /// CHECK:
    #[account(address = damm_v2::ID)]
    pub amm_program: UncheckedAccount<'info>,

    /// CHECK: base token mint
    #[account(mut)]
    pub base_mint: UncheckedAccount<'info>,
    /// CHECK: quote token mint
    #[account(mut)]
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK:
    #[account(mut)]
    pub token_a_vault: UncheckedAccount<'info>,
    /// CHECK:
    #[account(mut)]
    pub token_b_vault: UncheckedAccount<'info>,
    /// CHECK: base_vault
    #[account(
        mut,
        token::mint = base_mint,
        token::token_program = token_base_program
    )]
    pub base_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: quote vault
    #[account(
        mut,
        token::mint = quote_mint,
        token::token_program = token_quote_program
    )]
    pub quote_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: payer
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: token_program
    pub token_base_program: Interface<'info, TokenInterface>,
    /// CHECK: token_program
    pub token_quote_program: Interface<'info, TokenInterface>,
    /// CHECK: token_program
    pub token_2022_program: Interface<'info, TokenInterface>,
    /// CHECK: damm event authority
    pub damm_event_authority: UncheckedAccount<'info>,
    /// System program.
    pub system_program: Program<'info, System>,
    // Remaining accounts:
    // 0. [READ-ONLY] damm v2 config account
    // A DBC token badge is only valid within DBC, damm-v2 uses its own token badge
    // All damm-v2 configs used by DBC have the `CreatePoolWithoutMintValidation` permission, so a quote mint that is not permissionless-supported by damm-v2 can still migrate.
}

impl<'info> MigrateDammV2Ctx<'info> {
    #[allow(clippy::too_many_arguments)]
    fn create_pool(
        &self,
        pool_config: AccountInfo<'info>,
        liquidity: u128,
        sqrt_price: u128,
        bump: u8,
        migration_fee_option: MigrationFeeOption,
        migrate_collect_fee_mode: MigratedCollectFeeMode,
        config: &PoolConfig,
    ) -> Result<()> {
        let pool_authority_seeds = pool_authority_seeds!(bump);

        let cpi_create_pool_fn = || {
            flash_rent(
                self.pool_authority.to_account_info(),
                self.payer.to_account_info(),
                self.system_program.to_account_info(),
                || {
                    if migration_fee_option == MigrationFeeOption::Customizable {
                        let pool_fees = config.build_damm_v2_pool_fee_params()?;

                        let initialize_pool_params = InitializeCustomizablePoolParameters {
                            pool_fees,
                            sqrt_min_price: MIN_SQRT_PRICE,
                            sqrt_max_price: MAX_SQRT_PRICE,
                            has_alpha_vault: false,
                            liquidity,
                            sqrt_price,
                            activation_type: 1, // timestamp
                            collect_fee_mode: migrate_collect_fee_mode
                                .to_dammv2_collect_fee_mode()?,
                            activation_point: None,
                        };
                        damm_v2::cpi::initialize_pool_with_dynamic_config(
                            CpiContext::new_with_signer(
                                self.amm_program.key(),
                                damm_v2::cpi::accounts::InitializePoolWithDynamicConfig {
                                    creator: self.pool_authority.to_account_info(),
                                    position_nft_mint: self
                                        .first_position_nft_mint
                                        .to_account_info(),
                                    position_nft_account: self
                                        .first_position_nft_account
                                        .to_account_info(),
                                    payer: self.pool_authority.to_account_info(),
                                    pool_creator_authority: self.pool_authority.to_account_info(),
                                    config: pool_config.to_account_info(),
                                    pool_authority: self.damm_pool_authority.to_account_info(),
                                    pool: self.pool.to_account_info(),
                                    position: self.first_position.to_account_info(),
                                    token_a_mint: self.base_mint.to_account_info(),
                                    token_b_mint: self.quote_mint.to_account_info(),
                                    token_a_vault: self.token_a_vault.to_account_info(),
                                    token_b_vault: self.token_b_vault.to_account_info(),
                                    payer_token_a: self.base_vault.to_account_info(),
                                    payer_token_b: self.quote_vault.to_account_info(),
                                    token_a_program: self.token_base_program.to_account_info(),
                                    token_b_program: self.token_quote_program.to_account_info(),
                                    token_2022_program: self.token_2022_program.to_account_info(),
                                    system_program: self.system_program.to_account_info(),
                                    event_authority: self.damm_event_authority.to_account_info(),
                                    program: self.amm_program.to_account_info(),
                                },
                                &[&pool_authority_seeds[..]],
                            ),
                            initialize_pool_params,
                        )?;
                    } else {
                        damm_v2::cpi::initialize_pool(
                            CpiContext::new_with_signer(
                                self.amm_program.key(),
                                damm_v2::cpi::accounts::InitializePool {
                                    creator: self.pool_authority.to_account_info(),
                                    position_nft_mint: self
                                        .first_position_nft_mint
                                        .to_account_info(),
                                    position_nft_account: self
                                        .first_position_nft_account
                                        .to_account_info(),
                                    payer: self.pool_authority.to_account_info(),
                                    config: pool_config.to_account_info(),
                                    pool_authority: self.damm_pool_authority.to_account_info(),
                                    pool: self.pool.to_account_info(),
                                    position: self.first_position.to_account_info(),
                                    token_a_mint: self.base_mint.to_account_info(),
                                    token_b_mint: self.quote_mint.to_account_info(),
                                    token_a_vault: self.token_a_vault.to_account_info(),
                                    token_b_vault: self.token_b_vault.to_account_info(),
                                    payer_token_a: self.base_vault.to_account_info(),
                                    payer_token_b: self.quote_vault.to_account_info(),
                                    token_a_program: self.token_base_program.to_account_info(),
                                    token_b_program: self.token_quote_program.to_account_info(),
                                    token_2022_program: self.token_2022_program.to_account_info(),
                                    system_program: self.system_program.to_account_info(),
                                    event_authority: self.damm_event_authority.to_account_info(),
                                    program: self.amm_program.to_account_info(),
                                },
                                &[&pool_authority_seeds[..]],
                            ),
                            InitializePoolParameters {
                                liquidity,
                                sqrt_price,
                                activation_point: None,
                            },
                        )?;
                    }

                    Ok(())
                },
            )
        };

        cpi_with_account_lamport_and_owner_checking(
            cpi_create_pool_fn,
            self.pool_authority.to_account_info(),
        )
    }

    fn lock_liquidity_position(
        &self,
        liquidity_distribution: &LiquidityDistributionItem,
        position: &AccountInfo<'info>,
        position_nft_account: &AccountInfo<'info>,
        current_timestamp: u64,
    ) -> Result<()> {
        let mut called_functions: Vec<Box<dyn Fn() -> Result<()>>> = vec![];

        if liquidity_distribution.permanent_locked_liquidity > 0 {
            called_functions.push(Box::new(move || {
                let pool_authority_seeds = pool_authority_seeds!(BUMP);
                damm_v2::cpi::permanent_lock_position(
                    CpiContext::new_with_signer(
                        self.amm_program.key(),
                        damm_v2::cpi::accounts::PermanentLockPosition {
                            pool: self.pool.to_account_info(),
                            position: position.clone(),
                            position_nft_account: position_nft_account.clone(),
                            signer: self.pool_authority.to_account_info(),
                            event_authority: self.damm_event_authority.to_account_info(),
                            program: self.amm_program.to_account_info(),
                        },
                        &[&pool_authority_seeds[..]],
                    ),
                    liquidity_distribution.permanent_locked_liquidity,
                )
            }));
        }
        if liquidity_distribution.vested_liquidity > 0 {
            let vesting_params =
                liquidity_distribution.get_damm_v2_vesting_parameters(current_timestamp)?;

            called_functions.push(Box::new(move || {
                let pool_authority_seeds = pool_authority_seeds!(BUMP);
                damm_v2::cpi::lock_inner_position(
                    CpiContext::new_with_signer(
                        self.amm_program.key(),
                        damm_v2::cpi::accounts::LockInnerPosition {
                            pool: self.pool.to_account_info(),
                            position: position.clone(),
                            position_nft_account: position_nft_account.clone(),
                            signer: self.pool_authority.to_account_info(),
                            event_authority: self.damm_event_authority.to_account_info(),
                            program: self.amm_program.to_account_info(),
                        },
                        &[&pool_authority_seeds[..]],
                    ),
                    vesting_params,
                )
            }));
        }

        let flash_rent_and_lock_position = || {
            flash_rent(
                self.pool_authority.to_account_info(),
                self.payer.to_account_info(),
                self.system_program.to_account_info(),
                || {
                    for function in called_functions.iter() {
                        function()?;
                    }
                    Ok(())
                },
            )
        };

        cpi_with_account_lamport_and_owner_checking(
            flash_rent_and_lock_position,
            self.pool_authority.to_account_info(),
        )?;

        Ok(())
    }

    fn set_authority_for_position(
        &self,
        position_nft_account: &AccountInfo<'info>,
        new_authority: Pubkey,
        bump: u8,
    ) -> Result<()> {
        let pool_authority_seeds = pool_authority_seeds!(bump);
        set_authority(
            CpiContext::new_with_signer(
                self.token_2022_program.key(),
                SetAuthority {
                    current_authority: self.pool_authority.to_account_info(),
                    account_or_mint: position_nft_account.clone(),
                },
                &[&pool_authority_seeds[..]],
            ),
            AuthorityType::AccountOwner,
            Some(new_authority),
        )?;
        Ok(())
    }

    fn apply_transfer_fee_authority_option(
        &self,
        config: &PoolConfig,
        creator: Pubkey,
        bump: u8,
    ) -> Result<()> {
        if config.get_base_transfer_fee().is_none() {
            return Ok(());
        }

        let transfer_fee_authority_option = config.get_migrated_transfer_fee_authority_option()?;

        if transfer_fee_authority_option.is_immutable() {
            return Ok(());
        }

        let pool_authority_seeds = pool_authority_seeds!(bump);

        if transfer_fee_authority_option.should_zero_fee() {
            transfer_fee_set(
                CpiContext::new_with_signer(
                    self.token_base_program.key(),
                    TransferFeeSetTransferFee {
                        token_program_id: self.token_base_program.to_account_info(),
                        mint: self.base_mint.to_account_info(),
                        authority: self.pool_authority.to_account_info(),
                    },
                    &[&pool_authority_seeds[..]],
                ),
                0,
                0,
            )?;
        }

        set_authority(
            CpiContext::new_with_signer(
                self.token_base_program.key(),
                SetAuthority {
                    current_authority: self.pool_authority.to_account_info(),
                    account_or_mint: self.base_mint.to_account_info(),
                },
                &[&pool_authority_seeds[..]],
            ),
            AuthorityType::TransferFeeConfig,
            transfer_fee_authority_option.get_migrated_authority(creator, config.fee_claimer),
        )?;

        Ok(())
    }

    fn create_second_position(&self, total_liquidity: u128) -> Result<()> {
        self.create_second_position_without_liquidity()?;
        self.add_liquidity_to_second_position(total_liquidity)
    }

    fn create_second_position_without_liquidity(&self) -> Result<()> {
        msg!("create position");
        damm_v2::cpi::create_position(CpiContext::new(
            self.amm_program.key(),
            damm_v2::cpi::accounts::CreatePosition {
                owner: self.pool_authority.to_account_info(),
                pool: self.pool.to_account_info(),
                position_nft_mint: self
                    .second_position_nft_mint
                    .clone()
                    .unwrap()
                    .to_account_info(),
                position_nft_account: self
                    .second_position_nft_account
                    .clone()
                    .unwrap()
                    .to_account_info(),
                position: self.second_position.clone().unwrap().to_account_info(),
                pool_authority: self.damm_pool_authority.to_account_info(),
                payer: self.payer.to_account_info(),
                token_program: self.token_2022_program.to_account_info(),
                system_program: self.system_program.to_account_info(),
                event_authority: self.damm_event_authority.to_account_info(),
                program: self.amm_program.to_account_info(),
            },
        ))?;

        Ok(())
    }

    fn add_liquidity_to_second_position(&self, total_liquidity: u128) -> Result<()> {
        let pool_authority_seeds = pool_authority_seeds!(BUMP);
        msg!("add liquidity");
        cpi_with_account_lamport_and_owner_checking(
            || {
                damm_v2::cpi::add_liquidity(
                    CpiContext::new_with_signer(
                        self.amm_program.key(),
                        damm_v2::cpi::accounts::AddLiquidity {
                            pool: self.pool.to_account_info(),
                            position: self.second_position.clone().unwrap().to_account_info(),
                            token_a_account: self.base_vault.to_account_info(),
                            token_b_account: self.quote_vault.to_account_info(),
                            token_a_vault: self.token_a_vault.to_account_info(),
                            token_b_vault: self.token_b_vault.to_account_info(),
                            token_a_mint: self.base_mint.to_account_info(),
                            token_b_mint: self.quote_mint.to_account_info(),
                            position_nft_account: self
                                .second_position_nft_account
                                .clone()
                                .unwrap()
                                .to_account_info(),
                            signer: self.pool_authority.to_account_info(),
                            token_a_program: self.token_base_program.to_account_info(),
                            token_b_program: self.token_quote_program.to_account_info(),
                            event_authority: self.damm_event_authority.to_account_info(),
                            program: self.amm_program.to_account_info(),
                        },
                        &[&pool_authority_seeds[..]],
                    ),
                    AddLiquidityParameters {
                        liquidity_delta: total_liquidity,
                        token_a_amount_threshold: u64::MAX, // TODO should we take care for that
                        token_b_amount_threshold: u64::MAX,
                    },
                )
            },
            self.pool_authority.to_account_info(),
        )?;

        Ok(())
    }

    fn split_second_position(&self, numerator: u32) -> Result<()> {
        let pool_authority_seeds = pool_authority_seeds!(BUMP);
        msg!("split position");
        damm_v2::cpi::split_position2(
            CpiContext::new_with_signer(
                self.amm_program.key(),
                damm_v2::cpi::accounts::SplitPosition2 {
                    pool: self.pool.to_account_info(),
                    first_position: self.first_position.to_account_info(),
                    first_position_nft_account: self.first_position_nft_account.to_account_info(),
                    second_position: self.second_position.clone().unwrap().to_account_info(),
                    second_position_nft_account: self
                        .second_position_nft_account
                        .clone()
                        .unwrap()
                        .to_account_info(),
                    first_owner: self.pool_authority.to_account_info(),
                    second_owner: self.pool_authority.to_account_info(),
                    event_authority: self.damm_event_authority.to_account_info(),
                    program: self.amm_program.to_account_info(),
                },
                &[&pool_authority_seeds[..]],
            ),
            numerator,
        )
    }

    fn validate(
        &self,
        remaining_accounts: &'info [AccountInfo<'info>],
        config: &PoolConfig,
        virtual_pool: &PoolState,
        migration_fee_option: MigrationFeeOption,
    ) -> Result<()> {
        require!(
            !remaining_accounts.is_empty(),
            PoolError::MissingPoolConfigInRemainingAccount
        );
        let damm_config_loader: AccountLoader<'_, damm_v2::accounts::Config> =
            AccountLoader::try_from(&remaining_accounts[0])?;
        let damm_config = damm_config_loader.load()?;
        validate_config_key(&damm_config, migration_fee_option)?;

        require!(
            virtual_pool.base_vault.eq(&self.base_vault.key()),
            ErrorCode::ConstraintHasOne
        );
        require!(
            virtual_pool.quote_vault.eq(&self.quote_vault.key()),
            ErrorCode::ConstraintHasOne
        );
        require!(
            virtual_pool.config.eq(&self.config.key()),
            ErrorCode::ConstraintHasOne
        );

        require!(
            virtual_pool.get_migration_progress()? == MigrationProgress::LockedVesting,
            PoolError::NotPermitToDoThisAction
        );

        require!(
            virtual_pool.is_curve_complete(config.migration_quote_threshold),
            PoolError::PoolIsIncompleted
        );

        let migration_option = MigrationOption::try_from(config.migration_option)
            .map_err(|_| PoolError::InvalidMigrationOption)?;
        require!(
            migration_option == MigrationOption::DammV2,
            PoolError::InvalidMigrationOption
        );

        Ok(())
    }
}

fn validate_config_key(
    damm_config: &damm_v2::accounts::Config,
    migration_fee_option: MigrationFeeOption,
) -> Result<()> {
    // validate config key
    match migration_fee_option {
        MigrationFeeOption::Customizable => {
            // nothing to check
        }
        MigrationFeeOption::FixedBps25
        | MigrationFeeOption::FixedBps30
        | MigrationFeeOption::FixedBps100
        | MigrationFeeOption::FixedBps200
        | MigrationFeeOption::FixedBps400
        | MigrationFeeOption::FixedBps600 => {
            let fee_scheduler = bytemuck::try_from_bytes::<PodAlignedFeeTimeScheduler>(
                &damm_config.pool_fees.base_fee.data,
            )
            .map_err(|_| PoolError::UndeterminedError)?;

            let base_fee_mode: DammV2BaseFeeMode = fee_scheduler
                .base_fee_mode
                .try_into()
                .map_err(|_| PoolError::TypeCastFailed)?;

            // Validate it's fee scheduler linear | exponential
            require!(
                base_fee_mode == DammV2BaseFeeMode::FeeTimeSchedulerLinear
                    || base_fee_mode == DammV2BaseFeeMode::FeeTimeSchedulerExponential,
                PoolError::InvalidConfigAccount
            );

            let base_fee_bps = to_bps(
                fee_scheduler.cliff_fee_numerator.into(),
                damm_v2::constants::FEE_DENOMINATOR.into(),
            )?;

            // Validate no schedule
            require!(
                fee_scheduler.period_frequency == 0
                    && fee_scheduler.reduction_factor == 0
                    && fee_scheduler.number_of_period == 0,
                PoolError::InvalidConfigAccount
            );

            migration_fee_option.validate_base_fee(base_fee_bps)?;

            require!(
                damm_config.sqrt_min_price == MIN_SQRT_PRICE,
                PoolError::InvalidConfigAccount
            );

            require!(
                damm_config.sqrt_max_price == MAX_SQRT_PRICE,
                PoolError::InvalidConfigAccount
            );

            require!(
                damm_config.vault_config_key == Pubkey::default(),
                PoolError::InvalidConfigAccount
            );

            let activation_type = ActivationType::try_from(damm_config.activation_type)
                .map_err(|_| PoolError::TypeCastFailed)?;

            require!(
                activation_type == ActivationType::Timestamp,
                PoolError::InvalidConfigAccount
            );
        }
    }

    require!(
        damm_config.pool_creator_authority == const_pda::pool_authority::ID,
        PoolError::InvalidConfigAccount
    );

    Ok(())
}

pub fn handle_migrate_damm_v2<'info>(ctx: Context<'info, MigrateDammV2Ctx<'info>>) -> Result<()> {
    // the DAMM v2 config sits in the remaining accounts after the event authority and the program
    let (_, remaining_accounts) = strip_leading_event_cpi_accounts(ctx.remaining_accounts)?;

    // before migration, transfer fee is locked, so we can get it directly from config key
    let (is_legacy_config, base_transfer_fee) = {
        let config_loader = ConfigAccountLoader::try_from(&ctx.accounts.config)?;
        let config = config_loader.load()?;
        (config.is_legacy_config(), config.get_base_transfer_fee())
    };

    let quote_transfer_fee = get_epoch_transfer_fee(&ctx.accounts.quote_mint.to_account_info())?;

    if is_legacy_config {
        // legacy configs were not checked against the transfer fee restrictions
        // so they must use the original migration path, which does not handle transfer fee
        // only a fee that is non-zero at migration is rejected. this is the original handling for legacy config
        let has_quote_transfer_fee = quote_transfer_fee.is_some_and(|fee| !fee.is_zero());
        require!(
            !has_quote_transfer_fee,
            PoolError::QuoteMintHasNonZeroTransferFee
        );
        return process_migrate_damm_v2(ctx, remaining_accounts);
    }

    if base_transfer_fee.is_some()
        || has_transfer_fee_or_config_authority(&ctx.accounts.quote_mint.to_account_info())?
    {
        process_migrate_damm_v2_with_transfer_fee(
            ctx,
            remaining_accounts,
            base_transfer_fee,
            quote_transfer_fee,
        )
    } else {
        process_migrate_damm_v2(ctx, remaining_accounts)
    }
}

fn process_migrate_damm_v2<'info>(
    ctx: Context<'info, MigrateDammV2Ctx<'info>>,
    remaining_accounts: &'info [AccountInfo<'info>],
) -> Result<()> {
    let current_timestamp = Clock::get()?.unix_timestamp as u64;

    let config_loader = ConfigAccountLoader::try_from(&ctx.accounts.config)?;
    let config = config_loader.load()?;

    let migration_fee_option = MigrationFeeOption::try_from(config.migration_fee_option)
        .map_err(|_| PoolError::InvalidMigrationFeeOption)?;

    let pool_loader = PoolAccountLoader::try_from(&ctx.accounts.virtual_pool)?;
    let mut virtual_pool = pool_loader.load_mut()?;

    ctx.accounts.validate(
        remaining_accounts,
        &config,
        &virtual_pool,
        migration_fee_option,
    )?;

    let initial_quote_vault_amount = ctx.accounts.quote_vault.amount;
    let initial_base_vault_amount = ctx.accounts.base_vault.amount;

    let protocol_and_partner_base_fee = virtual_pool.get_protocol_and_trading_base_fee()?;

    let migrated_collect_fee_mode: MigratedCollectFeeMode =
        config.migrated_collect_fee_mode.safe_cast()?;

    let liquidity_handler = get_migration_handler(
        MigrationOption::DammV2,
        migrated_collect_fee_mode,
        config.migration_sqrt_price,
    );

    let (included_protocol_fee_migration_base_amount, included_protocol_fee_migration_quote_amount) =
        liquidity_handler.get_included_protocol_fee_migration_amounts_2(
            config.migration_base_threshold,
            config.migration_quote_threshold,
            config.migration_fee_percentage,
            initial_base_vault_amount.safe_sub(protocol_and_partner_base_fee)?,
        )?;

    let (protocol_migration_base_fee, protocol_migration_quote_fee) = liquidity_handler
        .get_migration_protocol_fees(
            included_protocol_fee_migration_base_amount,
            included_protocol_fee_migration_quote_amount,
            virtual_pool.protocol_liquidity_migration_fee_bps,
        )?;

    virtual_pool.save_protocol_liquidity_migration_fee(
        protocol_migration_base_fee,
        protocol_migration_quote_fee,
    );

    let excluded_protocol_fee_migration_base_amount =
        included_protocol_fee_migration_base_amount.safe_sub(protocol_migration_base_fee)?;
    let excluded_protocol_fee_migration_quote_amount =
        included_protocol_fee_migration_quote_amount.safe_sub(protocol_migration_quote_fee)?;

    let InitialPoolInformation {
        sqrt_price: pool_sqrt_price,
        distributable_liquidity,
        dead_liquidity,
    } = liquidity_handler.get_initial_pool_information(
        excluded_protocol_fee_migration_base_amount,
        excluded_protocol_fee_migration_quote_amount,
    )?;

    let LiquidityDistribution {
        partner: partner_liquidity_distribution,
        creator: creator_liquidity_distribution,
    } = config.get_liquidity_distribution(distributable_liquidity)?;

    let (
        first_position_liquidity_distribution,
        // we need mut to adjust second_position_liquidity_distribution later
        mut second_position_liquidity_distribution,
        first_position_owner,
        second_position_owner,
    ) = if partner_liquidity_distribution.get_total_liquidity()?
        > creator_liquidity_distribution.get_total_liquidity()?
    {
        (
            partner_liquidity_distribution,
            creator_liquidity_distribution,
            config.fee_claimer,
            virtual_pool.creator,
        )
    } else {
        (
            creator_liquidity_distribution,
            partner_liquidity_distribution,
            virtual_pool.creator,
            config.fee_claimer,
        )
    };

    // create pool
    msg!("create pool");
    ctx.accounts.create_pool(
        remaining_accounts[0].clone(),
        first_position_liquidity_distribution
            .get_total_liquidity()?
            .safe_add(dead_liquidity)?, // we add dead liquidity in first position liquidity
        pool_sqrt_price,
        const_pda::pool_authority::BUMP,
        migration_fee_option,
        migrated_collect_fee_mode,
        &config,
    )?;

    // lock lp
    if first_position_liquidity_distribution.get_total_locked_liquidity()? > 0 {
        ctx.accounts.lock_liquidity_position(
            &first_position_liquidity_distribution,
            &ctx.accounts.first_position.to_account_info(),
            &ctx.accounts.first_position_nft_account.to_account_info(),
            current_timestamp,
        )?;
    }

    msg!("transfer ownership of the first position");
    ctx.accounts.set_authority_for_position(
        &ctx.accounts.first_position_nft_account.to_account_info(),
        first_position_owner,
        const_pda::pool_authority::BUMP,
    )?;

    // reload quote reserve and base reserve
    ctx.accounts.quote_vault.reload()?;
    ctx.accounts.base_vault.reload()?;

    let deposited_base_amount =
        initial_base_vault_amount.safe_sub(ctx.accounts.base_vault.amount)?;
    let deposited_quote_amount =
        initial_quote_vault_amount.safe_sub(ctx.accounts.quote_vault.amount)?;

    let leftover_migration_base_amount =
        excluded_protocol_fee_migration_base_amount.safe_sub(deposited_base_amount)?;

    let leftover_migration_quote_amount =
        excluded_protocol_fee_migration_quote_amount.safe_sub(deposited_quote_amount)?;

    let liquidity_for_second_position = {
        let damm_pool_loader: AccountLoader<'_, damm_v2::accounts::Pool> =
            AccountLoader::try_from(ctx.accounts.pool.as_ref())?;
        let damm_pool = damm_pool_loader.load()?;
        liquidity_handler.calculate_liquidity_delta(
            leftover_migration_base_amount,
            leftover_migration_quote_amount,
            damm_pool.token_a_amount,
            damm_pool.token_b_amount,
            damm_pool.liquidity,
        )?
    };

    if liquidity_for_second_position > 0 {
        second_position_liquidity_distribution.adjust_liquidity(liquidity_for_second_position)?;

        msg!("create second position");

        ctx.accounts
            .create_second_position(liquidity_for_second_position)?;

        let Some(second_position) = ctx
            .accounts
            .second_position
            .as_ref()
            .map(|acc| acc.to_account_info())
        else {
            return Err(PoolError::InvalidAccount.into());
        };

        let Some(second_position_nft_account) = ctx
            .accounts
            .second_position_nft_account
            .as_ref()
            .map(|acc| acc.to_account_info())
        else {
            return Err(PoolError::InvalidAccount.into());
        };

        if second_position_liquidity_distribution.get_total_locked_liquidity()? > 0 {
            ctx.accounts.lock_liquidity_position(
                &second_position_liquidity_distribution,
                &second_position,
                &second_position_nft_account,
                current_timestamp,
            )?;
        }

        msg!("set authority for second position");
        ctx.accounts.set_authority_for_position(
            &second_position_nft_account,
            second_position_owner,
            const_pda::pool_authority::BUMP,
        )?;
    }

    virtual_pool.update_after_create_pool();

    // burn the rest of token in pool authority after migrated amount and fee
    ctx.accounts.base_vault.reload()?;

    // check whether we should burn token
    let non_burnable_amount =
        protocol_and_partner_base_fee.safe_add(protocol_migration_base_fee)?;

    let left_base_token = ctx
        .accounts
        .base_vault
        .amount
        .safe_sub(non_burnable_amount)?;

    let burnable_amount = config.get_burnable_amount_post_migration(left_base_token)?;

    if burnable_amount > 0 {
        let seeds = pool_authority_seeds!(const_pda::pool_authority::BUMP);
        anchor_spl::token_interface::burn(
            CpiContext::new_with_signer(
                ctx.accounts.token_base_program.key(),
                anchor_spl::token_interface::Burn {
                    mint: ctx.accounts.base_mint.to_account_info(),
                    from: ctx.accounts.base_vault.to_account_info(),
                    authority: ctx.accounts.pool_authority.to_account_info(),
                },
                &[&seeds[..]],
            ),
            burnable_amount,
        )?;
    }

    virtual_pool.set_migration_progress(MigrationProgress::CreatedPool.into());

    // TODO emit event

    Ok(())
}

fn process_migrate_damm_v2_with_transfer_fee<'info>(
    ctx: Context<'info, MigrateDammV2Ctx<'info>>,
    remaining_accounts: &'info [AccountInfo<'info>],
    base_transfer_fee: Option<TransferFee>,
    quote_transfer_fee: Option<TransferFee>,
) -> Result<()> {
    let current_timestamp = Clock::get()?.unix_timestamp as u64;

    let config_loader = ConfigAccountLoader::try_from(&ctx.accounts.config)?;
    let config = config_loader.load()?;

    // the rest of this handler relies on these restrictions
    config.validate_transfer_fee_restrictions()?;

    let migration_fee_option = MigrationFeeOption::try_from(config.migration_fee_option)
        .map_err(|_| PoolError::InvalidMigrationFeeOption)?;

    let pool_loader = PoolAccountLoader::try_from(&ctx.accounts.virtual_pool)?;
    let mut virtual_pool = pool_loader.load_mut()?;

    ctx.accounts.validate(
        remaining_accounts,
        &config,
        &virtual_pool,
        migration_fee_option,
    )?;

    let initial_quote_vault_amount = ctx.accounts.quote_vault.amount;
    let initial_base_vault_amount = ctx.accounts.base_vault.amount;

    let protocol_and_partner_base_fee = virtual_pool.get_protocol_and_trading_base_fee()?;

    let migrated_collect_fee_mode: MigratedCollectFeeMode =
        config.migrated_collect_fee_mode.safe_cast()?;

    // config with a transfer fee is restricted to compounding liquidity
    let liquidity_handler = CompoundingLiquidity {
        migration_sqrt_price: config.migration_sqrt_price,
    };

    let (included_protocol_fee_migration_base_amount, included_protocol_fee_migration_quote_amount) =
        liquidity_handler.get_included_protocol_fee_migration_amounts_2(
            config.migration_base_threshold,
            config.migration_quote_threshold,
            config.migration_fee_percentage,
            initial_base_vault_amount.safe_sub(protocol_and_partner_base_fee)?,
        )?;

    let (protocol_migration_base_fee, protocol_migration_quote_fee) = liquidity_handler
        .get_migration_protocol_fees(
            included_protocol_fee_migration_base_amount,
            included_protocol_fee_migration_quote_amount,
            virtual_pool.protocol_liquidity_migration_fee_bps,
        )?;

    let excluded_protocol_fee_migration_base_amount =
        included_protocol_fee_migration_base_amount.safe_sub(protocol_migration_base_fee)?;
    let excluded_protocol_fee_migration_quote_amount =
        included_protocol_fee_migration_quote_amount.safe_sub(protocol_migration_quote_fee)?;

    let (base_transfer_fee_amount, quote_transfer_fee_amount) = get_migration_transfer_fee_amounts(
        base_transfer_fee.as_ref(),
        quote_transfer_fee.as_ref(),
        excluded_protocol_fee_migration_base_amount,
        excluded_protocol_fee_migration_quote_amount,
    )?;

    let (migration_base_amount, migration_quote_amount) = liquidity_handler
        .get_migration_deposit_amounts(
            excluded_protocol_fee_migration_base_amount,
            excluded_protocol_fee_migration_quote_amount,
            excluded_protocol_fee_migration_base_amount.safe_sub(base_transfer_fee_amount)?,
            excluded_protocol_fee_migration_quote_amount.safe_sub(quote_transfer_fee_amount)?,
        )?;

    let InitialPoolInformation {
        sqrt_price: pool_sqrt_price,
        distributable_liquidity,
        dead_liquidity,
    } = liquidity_handler
        .get_initial_pool_information(migration_base_amount, migration_quote_amount)?;

    let LiquidityDistribution {
        partner: partner_liquidity_distribution,
        creator: creator_liquidity_distribution,
    } = config.get_liquidity_distribution(distributable_liquidity)?;

    let partner_liquidity_percentage = config
        .partner_liquidity_percentage
        .safe_add(config.partner_permanent_locked_liquidity_percentage)?
        .safe_add(config.partner_liquidity_vesting_info.vesting_percentage)?;
    let creator_liquidity_percentage = 100u8.safe_sub(partner_liquidity_percentage)?;

    let (
        first_position_liquidity_distribution,
        // we need mut to adjust second_position_liquidity_distribution later
        mut second_position_liquidity_distribution,
        first_position_owner,
        second_position_owner,
        second_position_liquidity_percentage,
    ) = if partner_liquidity_distribution.get_total_liquidity()?
        > creator_liquidity_distribution.get_total_liquidity()?
    {
        (
            partner_liquidity_distribution,
            creator_liquidity_distribution,
            config.fee_claimer,
            virtual_pool.creator,
            creator_liquidity_percentage,
        )
    } else {
        (
            creator_liquidity_distribution,
            partner_liquidity_distribution,
            virtual_pool.creator,
            config.fee_claimer,
            partner_liquidity_percentage,
        )
    };

    // create pool
    msg!("create pool");
    let total_position_liquidity = distributable_liquidity.safe_add(dead_liquidity)?;
    ctx.accounts.create_pool(
        remaining_accounts[0].clone(),
        total_position_liquidity, // the single deposit funds both positions plus dead liquidity
        pool_sqrt_price,
        const_pda::pool_authority::BUMP,
        migration_fee_option,
        migrated_collect_fee_mode,
        &config,
    )?;

    // the second position is split out of the first, so the transfer fee is not charged twice.
    let liquidity_numerator_for_second_position: u32 = SPLIT_POSITION_DENOMINATOR
        .safe_div(100)?
        .safe_mul(second_position_liquidity_percentage.into())?;

    // mirrors Position::get_unlocked_liquidity_by_numerator in damm-v2, which is used in apply_split_position
    // https://github.com/MeteoraAg/damm-v2/blob/f08b0d14876fcc52eb0bbf471f4fe74f206fc47b/programs/cp-amm/src/state/position.rs#L367-L376
    // https://github.com/MeteoraAg/damm-v2/blob/f08b0d14876fcc52eb0bbf471f4fe74f206fc47b/programs/cp-amm/src/state/pool.rs#L965-L973
    let split_liquidity_for_second_position = safe_mul_div_cast_u128(
        distributable_liquidity,
        liquidity_numerator_for_second_position.into(),
        SPLIT_POSITION_DENOMINATOR.into(),
        Rounding::Down,
    )?;

    let second_position_accounts = if split_liquidity_for_second_position > 0 {
        msg!("create second position");

        ctx.accounts.create_second_position_without_liquidity()?;
        ctx.accounts
            .split_second_position(liquidity_numerator_for_second_position)?;

        let Some(second_position_info) = ctx.accounts.second_position.as_ref() else {
            return Err(PoolError::InvalidAccount.into());
        };

        let Some(second_position) = ctx
            .accounts
            .second_position
            .as_ref()
            .map(|acc| acc.to_account_info())
        else {
            return Err(PoolError::InvalidAccount.into());
        };

        let Some(second_position_nft_account) = ctx
            .accounts
            .second_position_nft_account
            .as_ref()
            .map(|acc| acc.to_account_info())
        else {
            return Err(PoolError::InvalidAccount.into());
        };

        let second_position_loader: AccountLoader<'_, damm_v2::accounts::Position> =
            AccountLoader::try_from(second_position_info)?;
        let liquidity_for_second_position = second_position_loader.load()?.unlocked_liquidity;
        second_position_liquidity_distribution.adjust_liquidity(liquidity_for_second_position)?;

        Some((second_position, second_position_nft_account))
    } else {
        None
    };

    // lock lp
    if first_position_liquidity_distribution.get_total_locked_liquidity()? > 0 {
        ctx.accounts.lock_liquidity_position(
            &first_position_liquidity_distribution,
            &ctx.accounts.first_position.to_account_info(),
            &ctx.accounts.first_position_nft_account.to_account_info(),
            current_timestamp,
        )?;
    }

    if let Some((second_position, second_position_nft_account)) = second_position_accounts.as_ref()
    {
        if second_position_liquidity_distribution.get_total_locked_liquidity()? > 0 {
            ctx.accounts.lock_liquidity_position(
                &second_position_liquidity_distribution,
                second_position,
                second_position_nft_account,
                current_timestamp,
            )?;
        }
    }

    msg!("transfer ownership of the first position");
    ctx.accounts.set_authority_for_position(
        &ctx.accounts.first_position_nft_account.to_account_info(),
        first_position_owner,
        const_pda::pool_authority::BUMP,
    )?;

    if let Some((_, second_position_nft_account)) = second_position_accounts.as_ref() {
        msg!("set authority for second position");
        ctx.accounts.set_authority_for_position(
            second_position_nft_account,
            second_position_owner,
            const_pda::pool_authority::BUMP,
        )?;
    }

    msg!("apply the transfer fee authority option");
    ctx.accounts.apply_transfer_fee_authority_option(
        &config,
        virtual_pool.creator,
        const_pda::pool_authority::BUMP,
    )?;

    virtual_pool.update_after_create_pool();

    ctx.accounts.base_vault.reload()?;
    ctx.accounts.quote_vault.reload()?;

    // transfer fee will lower the amount of tokens migrated to dammv2 in order to init the pool at the fixed migration price
    // we will scale down either the quote or base based on the transfer fee.
    let total_deposited_base_amount =
        initial_base_vault_amount.safe_sub(ctx.accounts.base_vault.amount)?;
    let protocol_migration_base_fee = protocol_migration_base_fee.safe_add(
        excluded_protocol_fee_migration_base_amount.saturating_sub(total_deposited_base_amount),
    )?;

    let total_deposited_quote_amount =
        initial_quote_vault_amount.safe_sub(ctx.accounts.quote_vault.amount)?;
    let protocol_migration_quote_fee = protocol_migration_quote_fee.safe_add(
        excluded_protocol_fee_migration_quote_amount.saturating_sub(total_deposited_quote_amount),
    )?;

    virtual_pool.save_protocol_liquidity_migration_fee(
        protocol_migration_base_fee,
        protocol_migration_quote_fee,
    );

    // validate_transfer_fee_restrictions requires a constant token supply,
    // so there is no base token to burn here. the base that is not sent to the migrated pool
    // is attributed to the protocol above, so the leftover receiver gets the rest

    virtual_pool.set_migration_progress(MigrationProgress::CreatedPool.into());

    // TODO emit event

    Ok(())
}

pub fn get_migration_transfer_fee_amounts(
    base_transfer_fee: Option<&TransferFee>,
    quote_transfer_fee: Option<&TransferFee>,
    base_budget: u64,
    quote_budget: u64,
) -> Result<(u64, u64)> {
    let base_transfer = calculate_transfer_fee_excluded_amount(base_transfer_fee, base_budget)?;
    let quote_transfer = calculate_transfer_fee_excluded_amount(quote_transfer_fee, quote_budget)?;
    Ok((base_transfer.transfer_fee, quote_transfer.transfer_fee))
}
