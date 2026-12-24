use std::ops::{Deref, DerefMut};

use anchor_lang::prelude::*;
use num_enum::{IntoPrimitive, TryFromPrimitive};
use ruint::aliases::U256;
use static_assertions::const_assert_eq;

use crate::{
    base_fee::{get_base_fee_handler, BaseFeeHandler, FeeRateLimiter},
    constants::{
        fee::{
            FEE_DENOMINATOR, HOST_FEE_PERCENT, MAX_BASE_TRANSFER_FEE, MAX_BASIS_POINT,
            MAX_FEE_NUMERATOR, PROTOCOL_FEE_PERCENT, PROTOCOL_POOL_CREATION_FEE_PERCENT,
        },
        CONFIG_VERSION, MAX_CURVE_POINT_CONFIG, MAX_SQRT_PRICE, SWAP_BUFFER_PERCENTAGE,
    },
    damm_v2_utils::{
        calculate_dynamic_fee_params, get_max_unlocked_liquidity_at_current_point,
        BaseFeeMode as DammV2BaseFeeMode, DammV2DynamicFee, DammV2PodAlignedFeeMarketCapScheduler,
    },
    migration_handler::MigratedCollectFeeMode,
    params::{
        fee_parameters::{to_numerator, PoolFeeParameters},
        liquidity_distribution::{get_base_token_for_swap, LiquidityDistributionParameters},
        swap::TradeDirection,
    },
    safe_math::{SafeCast, SafeMath},
    u128x128_math::Rounding,
    utils_math::{safe_mul_div_cast_u128, safe_mul_div_cast_u64},
    LockedVestingParams, MigratedPoolMarketCapFeeSchedulerParams, MigrationFee, PoolError,
    TransferFeeParameters,
};
use anchor_spl::{
    token_2022::spl_token_2022::extension::transfer_fee::TransferFee,
    token_interface::spl_pod::primitives::{PodU16, PodU64},
};
use damm_v2::types::{
    BaseFeeParameters as DammV2BaseFeeParameters,
    BorshFeeMarketCapScheduler as DammV2BorshFeeMarketCapScheduler,
    BorshFeeTimeScheduler as DammV2BorshFeeTimeScheduler,
    DynamicFeeParameters as DammV2DynamicFeeParameters,
    PoolFeeParameters as DammV2PoolFeeParameters, VestingParameters as DammV2VestingParameters,
};

use super::fee::{FeeOnAmountResult, VolatilityTracker};

/// base fee mode
#[repr(u8)]
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    IntoPrimitive,
    TryFromPrimitive,
    AnchorDeserialize,
    AnchorSerialize,
)]
// https://www.desmos.com/calculator/oxdndn2xdx
pub enum BaseFeeMode {
    // fee = cliff_fee_numerator - passed_period * reduction_factor
    FeeSchedulerLinear,
    // fee = cliff_fee_numerator * (1-reduction_factor/10_000)^passed_period
    FeeSchedulerExponential,
    /// deprecated. existing pools are still supported. kept for backwards compatibility
    RateLimiter,
}

#[zero_copy]
#[derive(Debug, InitSpace, Default)]
pub struct PoolFeesConfig {
    pub base_fee: BaseFeeConfig,
    pub dynamic_fee: DynamicFeeConfig,
}

const_assert_eq!(PoolFeesConfig::INIT_SPACE, 80);

impl PoolFeesConfig {
    /// Calculates the total trading fee numerator by combining base fee and dynamic fee.
    /// The base fee is determined by the fee scheduler mode (linear or exponential) and time period.
    /// The dynamic fee is based on price volatility and is only applied if dynamic fees are enabled.
    /// The total fee is capped at MAX_FEE_NUMERATOR (99%) to ensure reasonable trading costs.
    ///
    /// Returns the total fee numerator that will be used to calculate actual trading fees.
    pub fn get_total_fee_numerator_from_included_fee_amount(
        &self,
        volatility_tracker: &VolatilityTracker,
        current_point: u64,
        activation_point: u64,
        included_fee_amount: u64,
        trade_direction: TradeDirection,
    ) -> Result<u64> {
        let base_fee_handler = self.base_fee.get_base_fee_handler()?;

        let base_fee_numerator = base_fee_handler.get_base_fee_numerator_from_included_fee_amount(
            current_point,
            activation_point,
            trade_direction,
            included_fee_amount,
        )?;

        self.get_total_fee_numerator(base_fee_numerator, volatility_tracker)
    }

    pub fn get_total_fee_numerator_from_excluded_fee_amount(
        &self,
        volatility_tracker: &VolatilityTracker,
        current_point: u64,
        activation_point: u64,
        excluded_fee_amount: u64,
        trade_direction: TradeDirection,
    ) -> Result<u64> {
        let base_fee_handler = self.base_fee.get_base_fee_handler()?;

        let base_fee_numerator = base_fee_handler.get_base_fee_numerator_from_excluded_fee_amount(
            current_point,
            activation_point,
            trade_direction,
            excluded_fee_amount,
        )?;

        self.get_total_fee_numerator(base_fee_numerator, volatility_tracker)
    }

    fn get_total_fee_numerator(
        &self,
        base_fee_numerator: u64,
        volatility_tracker: &VolatilityTracker,
    ) -> Result<u64> {
        let total_fee_numerator = self
            .dynamic_fee
            .get_variable_fee_numerator(volatility_tracker)?
            .safe_add(base_fee_numerator.into())?;

        // Cap the total fee at MAX_FEE_NUMERATOR
        let total_fee_numerator = if total_fee_numerator > MAX_FEE_NUMERATOR.into() {
            MAX_FEE_NUMERATOR
        } else {
            total_fee_numerator.try_into().unwrap()
        };

        Ok(total_fee_numerator)
    }

    pub fn get_fee_on_amount(
        &self,
        trade_fee_numerator: u64,
        amount: u64,
        has_referral: bool,
    ) -> Result<FeeOnAmountResult> {
        let (amount, trading_fee) =
            PoolFeesConfig::get_excluded_fee_amount(trade_fee_numerator, amount)?;

        let protocol_fee = safe_mul_div_cast_u64(
            trading_fee,
            PROTOCOL_FEE_PERCENT.into(),
            100,
            Rounding::Down,
        )?;

        // update trading fee
        let trading_fee: u64 = trading_fee.safe_sub(protocol_fee)?;

        let referral_fee = if has_referral {
            safe_mul_div_cast_u64(protocol_fee, HOST_FEE_PERCENT.into(), 100, Rounding::Down)?
        } else {
            0
        };

        let protocol_fee = protocol_fee.safe_sub(referral_fee)?;

        Ok(FeeOnAmountResult {
            amount,
            protocol_fee,
            referral_fee,
            trading_fee,
        })
    }

    pub fn get_excluded_fee_amount(
        trade_fee_numerator: u64,
        included_fee_amount: u64,
    ) -> Result<(u64, u64)> {
        let trading_fee: u64 = safe_mul_div_cast_u64(
            included_fee_amount,
            trade_fee_numerator,
            FEE_DENOMINATOR,
            Rounding::Up,
        )?;
        // update amount
        let excluded_fee_amount = included_fee_amount.safe_sub(trading_fee)?;
        Ok((excluded_fee_amount, trading_fee))
    }

    pub fn get_included_fee_amount(
        trade_fee_numerator: u64,
        excluded_fee_amount: u64,
    ) -> Result<(u64, u64)> {
        let included_fee_amount: u64 = safe_mul_div_cast_u64(
            excluded_fee_amount,
            FEE_DENOMINATOR,
            FEE_DENOMINATOR.safe_sub(trade_fee_numerator)?,
            Rounding::Up,
        )?;
        let fee_amount = included_fee_amount.safe_sub(excluded_fee_amount)?;
        Ok((included_fee_amount, fee_amount))
    }

    pub fn split_fees(&self, fee_amount: u64, has_referral: bool) -> Result<(u64, u64, u64)> {
        let protocol_fee =
            safe_mul_div_cast_u64(fee_amount, PROTOCOL_FEE_PERCENT.into(), 100, Rounding::Down)?;

        // update trading fee
        let trading_fee: u64 = fee_amount.safe_sub(protocol_fee)?;

        let referral_fee = if has_referral {
            safe_mul_div_cast_u64(protocol_fee, HOST_FEE_PERCENT.into(), 100, Rounding::Down)?
        } else {
            0
        };

        let protocol_fee = protocol_fee.safe_sub(referral_fee)?;

        Ok((trading_fee, protocol_fee, referral_fee))
    }

    pub fn get_min_base_fee_numerator(&self) -> Result<u64> {
        let base_fee_handler = self.base_fee.get_base_fee_handler()?;
        base_fee_handler.get_min_base_fee_numerator()
    }
}

#[zero_copy]
#[derive(Debug, InitSpace, Default)]
pub struct BaseFeeConfig {
    pub cliff_fee_numerator: u64,
    // reverse order to ensure it is backward-compatible on fee scheduler
    // first_factor: number_of_period, period_frequency: second_factor, reduction_factor: third_factor
    pub second_factor: u64,
    pub third_factor: u64,
    pub first_factor: u16,
    pub base_fee_mode: u8,
    pub padding_0: [u8; 5],
}

const_assert_eq!(BaseFeeConfig::INIT_SPACE, 32);

impl BaseFeeConfig {
    pub fn get_fee_rate_limiter(&self) -> Result<FeeRateLimiter> {
        let base_fee_mode =
            BaseFeeMode::try_from(self.base_fee_mode).map_err(|_| PoolError::InvalidBaseFeeMode)?;
        if base_fee_mode == BaseFeeMode::RateLimiter {
            Ok(FeeRateLimiter {
                cliff_fee_numerator: self.cliff_fee_numerator,
                reference_amount: self.third_factor,
                max_limiter_duration: self.second_factor,
                fee_increment_bps: self.first_factor,
            })
        } else {
            Err(PoolError::InvalidFeeRateLimiter.into())
        }
    }

    pub fn get_base_fee_handler(&self) -> Result<Box<dyn BaseFeeHandler>> {
        get_base_fee_handler(
            self.cliff_fee_numerator,
            self.first_factor,
            self.second_factor,
            self.third_factor,
            self.base_fee_mode,
        )
    }

    pub fn is_fee_rate_limiter_applied(&self, trade_fee_numerator: u64) -> Result<bool> {
        let base_fee_mode =
            BaseFeeMode::try_from(self.base_fee_mode).map_err(|_| PoolError::InvalidBaseFeeMode)?;

        if base_fee_mode == BaseFeeMode::RateLimiter {
            return Ok(trade_fee_numerator > self.cliff_fee_numerator);
        }

        Ok(false)
    }

    pub fn validate_min_base_fee(&self) -> Result<()> {
        let base_fee_handler = self.get_base_fee_handler()?;
        base_fee_handler.validate_min_base_fee()?;

        Ok(())
    }
}

#[zero_copy]
#[derive(Debug, InitSpace, Default)]
pub struct DynamicFeeConfig {
    pub initialized: u8, // 0, ignore for dynamic fee
    pub padding: [u8; 7],
    pub max_volatility_accumulator: u32,
    pub variable_fee_control: u32,
    pub bin_step: u16,
    pub filter_period: u16,
    pub decay_period: u16,
    pub reduction_factor: u16,
    pub padding2: [u8; 8], // Add padding for u128 alignment
    pub bin_step_u128: u128,
}

const_assert_eq!(DynamicFeeConfig::INIT_SPACE, 48);

impl DynamicFeeConfig {
    pub fn is_dynamic_fee_enable(&self) -> bool {
        self.initialized != 0
    }

    pub fn get_variable_fee_numerator(
        &self,
        volatility_tracker: &VolatilityTracker,
    ) -> Result<u128> {
        if !self.is_dynamic_fee_enable() {
            return Ok(0);
        }

        // 1. Computing the squared price movement (volatility_accumulator * bin_step)^2
        let square_vfa_bin: u128 = volatility_tracker
            .volatility_accumulator
            .safe_mul(self.bin_step.into())?
            .checked_pow(2)
            .ok_or_else(|| PoolError::MathOverflow)?;

        // 2. Multiplying by the fee control factor
        let v_fee = square_vfa_bin.safe_mul(self.variable_fee_control.into())?;

        // 3. Scaling down the result to fit within u64 range (dividing by 1e11 and rounding up)
        let scaled_v_fee = v_fee.safe_add(99_999_999_999)?.safe_div(100_000_000_000)?;

        Ok(scaled_v_fee)
    }
}

#[zero_copy]
#[derive(Debug, InitSpace, Default)]
pub struct LockedVestingConfig {
    pub amount_per_period: u64,
    pub cliff_duration_from_migration_time: u64,
    pub frequency: u64,
    pub number_of_period: u64,
    pub cliff_unlock_amount: u64,
    pub _padding: u64,
}

const_assert_eq!(LockedVestingConfig::INIT_SPACE, 48);

impl LockedVestingConfig {
    pub fn to_locked_vesting_params(&self) -> LockedVestingParams {
        LockedVestingParams {
            amount_per_period: self.amount_per_period,
            cliff_duration_from_migration_time: self.cliff_duration_from_migration_time,
            frequency: self.frequency,
            number_of_period: self.number_of_period,
            cliff_unlock_amount: self.cliff_unlock_amount,
        }
    }
}

#[repr(u8)]
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    IntoPrimitive,
    TryFromPrimitive,
    AnchorDeserialize,
    AnchorSerialize,
    Default,
)]
pub enum TokenAuthorityOption {
    // Creator has permission to update update_authority
    #[default]
    CreatorUpdateAuthority,
    // No one has permission to update the authority
    Immutable,
    // Partner has permission to update update_authority
    PartnerUpdateAuthority,
    // Only allowed for transfer-hook configs. Creating a non-transfer-hook config or initializing a non-transfer-hook pool with this option will fail.
    CreatorUpdateAndMintAuthority,
    // Only allowed for transfer-hook configs. Creating a non-transfer-hook config or initializing a non-transfer-hook pool with this option will fail.
    PartnerUpdateAndMintAuthority,
}

impl TokenAuthorityOption {
    pub fn get_update_authority(&self, creator: Pubkey, partner: Pubkey) -> Option<Pubkey> {
        match *self {
            TokenAuthorityOption::CreatorUpdateAndMintAuthority
            | TokenAuthorityOption::CreatorUpdateAuthority => Some(creator),

            TokenAuthorityOption::PartnerUpdateAndMintAuthority
            | TokenAuthorityOption::PartnerUpdateAuthority => Some(partner),
            TokenAuthorityOption::Immutable => None,
        }
    }

    pub fn has_mint_authority(&self) -> bool {
        matches!(
            *self,
            TokenAuthorityOption::CreatorUpdateAndMintAuthority
                | TokenAuthorityOption::PartnerUpdateAndMintAuthority
        )
    }

    pub fn is_partner_authority(&self) -> bool {
        matches!(
            *self,
            TokenAuthorityOption::PartnerUpdateAuthority
                | TokenAuthorityOption::PartnerUpdateAndMintAuthority
        )
    }

    pub fn get_mint_authority(&self, creator: Pubkey, partner: Pubkey) -> Option<Pubkey> {
        match *self {
            TokenAuthorityOption::CreatorUpdateAndMintAuthority => Some(creator),
            TokenAuthorityOption::PartnerUpdateAndMintAuthority => Some(partner),
            _ => None,
        }
    }
}

#[repr(u8)]
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    IntoPrimitive,
    TryFromPrimitive,
    AnchorDeserialize,
    AnchorSerialize,
)]
pub enum TransferFeeWithheldAuthority {
    Partner,
    Creator,
}

impl TransferFeeWithheldAuthority {
    pub fn get_authority(&self, creator: Pubkey, partner: Pubkey) -> Pubkey {
        match *self {
            TransferFeeWithheldAuthority::Partner => partner,
            TransferFeeWithheldAuthority::Creator => creator,
        }
    }
}

#[repr(u8)]
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    IntoPrimitive,
    TryFromPrimitive,
    AnchorDeserialize,
    AnchorSerialize,
    Default,
)]
pub enum MigratedTransferFeeAuthorityOption {
    /// The base mint is created without a transfer fee config authority
    #[default]
    Immutable,
    /// Schedule the fee to zero, then revoke the authority. The fee change takes 2 epoch to land after migration
    RevokeZeroFee,
    /// Set authority to the pool creator. Revoked if the creator is Pubkey::default()
    Creator,
    /// Set authority to the partner. Revoked if the partner is Pubkey::default(), which should not be possible
    Partner,
}

impl MigratedTransferFeeAuthorityOption {
    pub fn is_immutable(&self) -> bool {
        matches!(*self, MigratedTransferFeeAuthorityOption::Immutable)
    }

    pub fn get_migrated_authority(&self, creator: Pubkey, partner: Pubkey) -> Option<Pubkey> {
        let authority = match *self {
            MigratedTransferFeeAuthorityOption::Immutable
            | MigratedTransferFeeAuthorityOption::RevokeZeroFee => None,
            MigratedTransferFeeAuthorityOption::Creator => Some(creator),
            MigratedTransferFeeAuthorityOption::Partner => Some(partner),
        };

        // can be Pubkey::default() if pool creator transfer_pool_creator to Pubkey::default to revoke their pool creator authority
        authority.filter(|authority| authority.ne(&Pubkey::default()))
    }

    pub fn should_zero_fee(&self) -> bool {
        matches!(*self, MigratedTransferFeeAuthorityOption::RevokeZeroFee)
    }
}

#[repr(u8)]
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    IntoPrimitive,
    TryFromPrimitive,
    AnchorDeserialize,
    AnchorSerialize,
)]
pub enum MigrationOption {
    /// Deprecated for new configs and pools. DAMM v1 rejects pool creation, so an operator migrates existing pools to DAMM v2.
    /// Kept for backwards compatibility.
    MeteoraDamm,
    DammV2,
}

#[repr(u8)]
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    IntoPrimitive,
    TryFromPrimitive,
    AnchorDeserialize,
    AnchorSerialize,
)]
pub enum TokenType {
    SplToken,
    Token2022,
}

#[repr(u8)]
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    IntoPrimitive,
    TryFromPrimitive,
    AnchorDeserialize,
    AnchorSerialize,
)]
pub enum MigrationFeeOption {
    FixedBps25,   // 0.25% (0)
    FixedBps30,   // 0.3%  (1)
    FixedBps100,  // 1%    (2)
    FixedBps200,  // 2%    (3)
    FixedBps400,  // 4%    (4)
    FixedBps600,  // 6%    (5)
    Customizable, // Migration with customizable pool (6)
}

impl MigrationFeeOption {
    pub fn validate_base_fee(&self, base_fee_bps: u64) -> Result<()> {
        match *self {
            MigrationFeeOption::FixedBps25 => {
                require!(base_fee_bps == 25, PoolError::InvalidMigrationFeeOption);
            }
            MigrationFeeOption::FixedBps30 => {
                require!(base_fee_bps == 30, PoolError::InvalidMigrationFeeOption);
            }
            MigrationFeeOption::FixedBps100 => {
                require!(base_fee_bps == 100, PoolError::InvalidMigrationFeeOption);
            }
            MigrationFeeOption::FixedBps200 => {
                require!(base_fee_bps == 200, PoolError::InvalidMigrationFeeOption);
            }
            MigrationFeeOption::FixedBps400 => {
                require!(base_fee_bps == 400, PoolError::InvalidMigrationFeeOption);
            }
            MigrationFeeOption::FixedBps600 => {
                require!(base_fee_bps == 600, PoolError::InvalidMigrationFeeOption);
            }
            MigrationFeeOption::Customizable => {
                // nothing to check
            }
        }
        Ok(())
    }
}

#[account(zero_copy)]
#[derive(InitSpace, Debug, Default)]
pub struct PoolConfig {
    /// quote mint
    pub quote_mint: Pubkey,
    /// Address to get the fee
    pub fee_claimer: Pubkey,
    /// Address to receive extra base token after migration, in case token is fixed supply
    pub leftover_receiver: Pubkey,
    /// Pool fee
    pub pool_fees: PoolFeesConfig,
    // Partner liquidity vesting info, only available for DAMM v2 migration
    pub partner_liquidity_vesting_info: LiquidityVestingInfo,
    // Creator liquidity vesting info, only available for DAMM v2 migration
    pub creator_liquidity_vesting_info: LiquidityVestingInfo,
    /// Base mint transfer fee in basis points
    pub transfer_fee_basis_points: u16,
    /// See TransferFeeWithheldAuthority (0 means partner, 1 means creator)
    pub transfer_fee_withheld_authority: u8,
    /// See MigratedTransferFeeAuthorityOption
    pub migrated_transfer_fee_authority_option: u8,
    /// Transfer fee flag
    pub transfer_fee_flag: u8,
    /// Padding for future use
    pub padding_0: [u8; 9],
    /// Previously was protocol and referral fee percent. Beware of tombstone.
    pub padding_1: u16,
    /// Collect fee mode
    pub collect_fee_mode: u8,
    /// migration option
    pub migration_option: u8,
    /// whether mode slot or timestamp
    pub activation_type: u8,
    /// token decimals
    pub token_decimal: u8,
    /// config version, see `CONFIG_VERSION`
    pub version: u8,
    /// token type of base token
    pub token_type: u8,
    /// quote token flag
    pub quote_token_flag: u8,
    /// partner locked liquidity percentage
    pub partner_permanent_locked_liquidity_percentage: u8,
    /// partner liquidity percentage
    pub partner_liquidity_percentage: u8,
    /// creator post migration fee percentage
    pub creator_permanent_locked_liquidity_percentage: u8,
    /// creator liquidity percentage
    pub creator_liquidity_percentage: u8,
    /// migration fee option
    pub migration_fee_option: u8,
    /// flag to indicate whether token is dynamic supply (0) or fixed supply (1)
    pub fixed_token_supply_flag: u8,
    /// creator trading fee percentage
    pub creator_trading_fee_percentage: u8,
    /// token update authority
    pub token_update_authority: u8,
    /// migration fee percentage
    pub migration_fee_percentage: u8,
    /// creator migration fee percentage
    pub creator_migration_fee_percentage: u8,
    pub padding_2: [u8; 7],
    /// swap base amount
    pub swap_base_amount: u64,
    /// migration quote threshold (in quote token)
    pub migration_quote_threshold: u64,
    /// migration base threshold (in base token)
    pub migration_base_threshold: u64,
    /// migration sqrt price
    pub migration_sqrt_price: u128,
    /// locked vesting config
    pub locked_vesting_config: LockedVestingConfig,
    /// pre migration token supply
    pub pre_migration_token_supply: u64,
    /// post migration token supply
    pub post_migration_token_supply: u64,
    /// migrated pool collect fee mode
    pub migrated_collect_fee_mode: u8,
    /// migrated dynamic fee option.
    pub migrated_dynamic_fee: u8,
    /// migrated pool fee in bps
    pub migrated_pool_fee_bps: u16,
    pub migrated_pool_base_fee_mode: u8,
    pub enable_first_swap_with_min_fee: u8,
    /// compounding fee bps for migrated DAMM v2 pool, should only be non-zero if migrated_collect_fee_mode is 2 (Compounding)
    pub migrated_compounding_fee_bps: u16,
    /// pool creation fee in lamports value
    pub pool_creation_fee: u64,
    /// serialized MigratedPoolMarketCapFeeSchedulerParams, only used when migrated_pool_base_fee_mode is market cap scheduler
    pub migrated_pool_base_fee_bytes: [u8; 16],
    /// minimum price
    pub sqrt_start_price: u128,
    /// curve, only use 20 point firstly, we can extend that latter
    // each distribution will include curve[i].sqrt_price + curve[i+1].sqrt_price + curve[i+1].liquidity
    // for the first: sqrt_start_price + curve[0].sqrt_price + curve[0].liquidity
    pub curve: [LiquidityDistributionConfig; MAX_CURVE_POINT_CONFIG],
}

const_assert_eq!(PoolConfig::INIT_SPACE, 1040);

#[account(zero_copy)]
#[derive(InitSpace, Debug, Default)]
pub struct ConfigWithTransferHook {
    pub config: PoolConfig,
    pub transfer_hook_program: Pubkey,
    pub padding_0: [u64; 6],
}

const_assert_eq!(ConfigWithTransferHook::INIT_SPACE, 1120);

impl Deref for ConfigWithTransferHook {
    type Target = PoolConfig;
    fn deref(&self) -> &Self::Target {
        &self.config
    }
}

impl DerefMut for ConfigWithTransferHook {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.config
    }
}

#[zero_copy]
#[derive(Debug, Default, InitSpace)]
pub struct LiquidityVestingInfo {
    pub is_initialized: u8,
    pub vesting_percentage: u8,
    pub _padding: [u8; 2],
    pub bps_per_period: u16,
    pub number_of_periods: u16,
    pub frequency: u32,
    pub cliff_duration_from_migration_time: u32,
}

const_assert_eq!(LiquidityVestingInfo::INIT_SPACE, 16);

impl LiquidityVestingInfo {
    pub fn get_liquidity_locked_bps_at_n_seconds(&self, n_seconds: u64) -> Result<u16> {
        if self.is_initialized == 0 {
            return Ok(0);
        }

        // we just assume total liquidity is max
        let total_liquidity = u128::MAX;
        let current_time = 0;
        let time_after_n_seconds = n_seconds;

        let total_vested_liquidity = safe_mul_div_cast_u128(
            total_liquidity,
            self.vesting_percentage.into(),
            100,
            Rounding::Down,
        )?;

        // just use current time as zero
        let vesting_parameters =
            self.get_damm_v2_vesting_parameters(total_vested_liquidity, current_time)?;
        let unlocked_liquidity =
            get_max_unlocked_liquidity_at_current_point(&vesting_parameters, time_after_n_seconds)?;
        let locked_liquidity = total_vested_liquidity.safe_sub(unlocked_liquidity)?;

        let liquidity_locked_bps = safe_mul_div_cast_u128(
            locked_liquidity,
            MAX_BASIS_POINT.into(),
            total_liquidity,
            Rounding::Down,
        )?;

        let liquidity_locked_bps =
            u16::try_from(liquidity_locked_bps).map_err(|_| PoolError::TypeCastFailed)?;
        Ok(liquidity_locked_bps)
    }

    pub fn get_damm_v2_vesting_parameters(
        &self,
        total_vested_liquidity: u128,
        current_timestamp: u64,
    ) -> Result<DammV2VestingParameters> {
        let mut frequency = self.frequency;
        let mut number_of_period = self.number_of_periods;
        let mut cliff_duration_from_migration_time = self.cliff_duration_from_migration_time;

        let bps_per_period = self.bps_per_period;

        let total_bps_after_cliff = bps_per_period.safe_mul(number_of_period)?;

        let total_vesting_liquidity_after_cliff = safe_mul_div_cast_u128(
            total_vested_liquidity,
            total_bps_after_cliff.into(),
            MAX_BASIS_POINT.into(),
            Rounding::Down,
        )?;

        let liquidity_per_period: u128 = if number_of_period > 0 {
            total_vesting_liquidity_after_cliff.safe_div(number_of_period.into())?
        } else {
            0
        };
        // if liquidity_per_period == 0 (due to precision loss), we would need to adjust number_of_period and frequency to zero
        // so the vesting is cliff-only lock
        if liquidity_per_period == 0 {
            number_of_period = 0;
            frequency = 0;
            // because of the validation so we need to avoid cliff_point == current_timestamp
            // https://github.com/MeteoraAg/damm-v2/blob/7ad310c90c8d64851aa02524e2127658af9cab8a/programs/cp-amm/src/instructions/ix_lock_position.rs#L42
            cliff_duration_from_migration_time = cliff_duration_from_migration_time.max(1);
        }

        let cliff_unlock_liquidity = total_vested_liquidity
            .safe_sub(liquidity_per_period.safe_mul(number_of_period.into())?)?;

        let cliff_point = current_timestamp.safe_add(cliff_duration_from_migration_time.into())?;

        Ok(DammV2VestingParameters {
            cliff_point: Some(cliff_point),
            liquidity_per_period,
            cliff_unlock_liquidity,
            period_frequency: frequency.into(),
            number_of_period,
        })
    }
}

#[zero_copy]
#[derive(InitSpace, Debug, Default)]
pub struct LiquidityDistributionConfig {
    pub sqrt_price: u128,
    pub liquidity: u128,
}

impl LiquidityDistributionConfig {
    pub fn to_liquidity_distribution_parameters(&self) -> LiquidityDistributionParameters {
        LiquidityDistributionParameters {
            sqrt_price: self.sqrt_price,
            liquidity: self.liquidity,
        }
    }
}

/// config with a transfer fee must follow these restrictions,
/// checked on the parameters in create_config2 and on the stored config in migration
pub trait TransferFeeRestrictions {
    fn is_constant_token_supply(&self) -> bool;
    fn has_locked_vesting(&self) -> bool;
    fn migration_fee_option(&self) -> u8;
    fn migrated_collect_fee_mode(&self) -> u8;

    fn validate_transfer_fee_restrictions(&self) -> Result<()> {
        require!(
            self.is_constant_token_supply(),
            PoolError::InvalidTokenSupply
        );
        require!(
            !self.has_locked_vesting(),
            PoolError::InvalidVestingParameters
        );
        let migration_fee_option = MigrationFeeOption::try_from(self.migration_fee_option())
            .map_err(|_| PoolError::InvalidMigrationFeeOption)?;
        require!(
            migration_fee_option == MigrationFeeOption::Customizable,
            PoolError::InvalidMigrationFeeOption
        );
        let migrated_collect_fee_mode =
            MigratedCollectFeeMode::try_from(self.migrated_collect_fee_mode())
                .map_err(|_| PoolError::InvalidCollectFeeMode)?;
        require!(
            migrated_collect_fee_mode == MigratedCollectFeeMode::Compounding,
            PoolError::InvalidMigratedPoolFee
        );
        Ok(())
    }
}

impl TransferFeeRestrictions for PoolConfig {
    fn is_constant_token_supply(&self) -> bool {
        self.is_fixed_token_supply()
            && self.pre_migration_token_supply == self.post_migration_token_supply
    }

    fn has_locked_vesting(&self) -> bool {
        self.locked_vesting_config
            .to_locked_vesting_params()
            .has_vesting()
    }

    fn migration_fee_option(&self) -> u8 {
        self.migration_fee_option
    }

    fn migrated_collect_fee_mode(&self) -> u8 {
        self.migrated_collect_fee_mode
    }
}

impl PoolConfig {
    #[allow(clippy::too_many_arguments)]
    pub fn init(
        &mut self,
        quote_mint: &Pubkey,
        fee_claimer: &Pubkey,
        leftover_receiver: &Pubkey,
        pool_fees: &PoolFeeParameters,
        creator_trading_fee_percentage: u8,
        token_update_authority: u8,
        migration_fee: MigrationFee,
        collect_fee_mode: u8,
        migration_option: u8,
        activation_type: u8,
        token_decimal: u8,
        token_type: u8,
        quote_token_flag: u8,
        partner_permanent_locked_liquidity_percentage: u8,
        partner_liquidity_percentage: u8,
        creator_permanent_locked_liquidity_percentage: u8,
        creator_liquidity_percentage: u8,
        locked_vesting_params: &LockedVestingParams,
        migration_fee_option: u8,
        swap_base_amount: u64,
        migration_quote_threshold: u64,
        migration_base_threshold: u64,
        migration_sqrt_price: u128,
        sqrt_start_price: u128,
        fixed_token_supply_flag: u8,
        pre_migration_token_supply: u64,
        post_migration_token_supply: u64,
        migrated_pool_fee_bps: u16,
        migrated_collect_fee_mode: u8,
        migrated_dynamic_fee: u8,
        pool_creation_fee: u64,
        partner_liquidity_vesting_info: LiquidityVestingInfo,
        creator_liquidity_vesting_info: LiquidityVestingInfo,
        migrated_pool_base_fee_mode: u8,
        migrated_compounding_fee_bps: u16,
        migrated_pool_market_cap_fee_scheduler: MigratedPoolMarketCapFeeSchedulerParams,
        curve: &[LiquidityDistributionParameters],
        enable_creator_first_swap_with_min_fee: u8,
        transfer_fee_parameters: Option<TransferFeeParameters>,
    ) -> Result<()> {
        self.version = CONFIG_VERSION;
        self.quote_mint = *quote_mint;
        self.fee_claimer = *fee_claimer;
        self.leftover_receiver = *leftover_receiver;
        self.pool_fees = pool_fees.to_pool_fees_config();
        self.creator_trading_fee_percentage = creator_trading_fee_percentage;
        self.token_update_authority = token_update_authority;
        self.migration_fee_percentage = migration_fee.fee_percentage;
        self.creator_migration_fee_percentage = migration_fee.creator_fee_percentage;
        self.collect_fee_mode = collect_fee_mode;
        self.migration_option = migration_option;
        self.activation_type = activation_type;
        self.token_decimal = token_decimal;
        self.swap_base_amount = swap_base_amount;
        self.migration_quote_threshold = migration_quote_threshold;
        self.migration_base_threshold = migration_base_threshold;
        self.migration_sqrt_price = migration_sqrt_price;
        self.sqrt_start_price = sqrt_start_price;
        self.token_type = token_type;
        self.quote_token_flag = quote_token_flag;

        self.partner_liquidity_percentage = partner_liquidity_percentage;
        self.partner_permanent_locked_liquidity_percentage =
            partner_permanent_locked_liquidity_percentage;

        self.creator_liquidity_percentage = creator_liquidity_percentage;
        self.creator_permanent_locked_liquidity_percentage =
            creator_permanent_locked_liquidity_percentage;

        self.locked_vesting_config = locked_vesting_params.to_locked_vesting_config();
        self.migration_fee_option = migration_fee_option;
        self.fixed_token_supply_flag = fixed_token_supply_flag;
        self.pre_migration_token_supply = pre_migration_token_supply;
        self.post_migration_token_supply = post_migration_token_supply;
        self.migrated_pool_fee_bps = migrated_pool_fee_bps;
        self.migrated_collect_fee_mode = migrated_collect_fee_mode;
        self.migrated_dynamic_fee = migrated_dynamic_fee;
        self.migrated_compounding_fee_bps = migrated_compounding_fee_bps;
        self.pool_creation_fee = pool_creation_fee;

        self.creator_liquidity_vesting_info = creator_liquidity_vesting_info;
        self.partner_liquidity_vesting_info = partner_liquidity_vesting_info;

        self.migrated_pool_base_fee_mode = migrated_pool_base_fee_mode;

        let mut migrated_pool_fees_bytes =
            Vec::with_capacity(MigratedPoolMarketCapFeeSchedulerParams::INIT_SPACE);
        migrated_pool_market_cap_fee_scheduler.serialize(&mut migrated_pool_fees_bytes)?;

        self.migrated_pool_base_fee_bytes = migrated_pool_fees_bytes
            .try_into()
            .map_err(|_| PoolError::UndeterminedError)?;

        self.enable_first_swap_with_min_fee = enable_creator_first_swap_with_min_fee;

        for (i, item) in curve.iter().enumerate() {
            self.curve[i] = item.to_liquidity_distribution_config();
        }

        if let Some(transfer_fee) = transfer_fee_parameters {
            self.transfer_fee_flag = 1;
            self.transfer_fee_basis_points = transfer_fee.transfer_fee_basis_points;
            self.transfer_fee_withheld_authority = transfer_fee.withheld_authority;
            self.migrated_transfer_fee_authority_option =
                transfer_fee.migrated_transfer_fee_authority_option;
        }

        Ok(())
    }

    pub fn has_base_transfer_fee(&self) -> bool {
        self.transfer_fee_flag == 1
    }

    pub fn get_base_transfer_fee(&self) -> Option<TransferFee> {
        if !self.has_base_transfer_fee() {
            return None;
        }
        Some(TransferFee {
            epoch: PodU64::from(0),
            transfer_fee_basis_points: PodU16::from(self.transfer_fee_basis_points),
            maximum_fee: PodU64::from(MAX_BASE_TRANSFER_FEE),
        })
    }

    pub fn get_transfer_fee_withheld_authority(&self, creator: Pubkey) -> Result<Pubkey> {
        let withheld_authority =
            TransferFeeWithheldAuthority::try_from(self.transfer_fee_withheld_authority)
                .map_err(|_| PoolError::InvalidTransferFeeParameters)?;
        Ok(withheld_authority.get_authority(creator, self.fee_claimer))
    }

    pub fn get_migrated_transfer_fee_authority_option(
        &self,
    ) -> Result<MigratedTransferFeeAuthorityOption> {
        MigratedTransferFeeAuthorityOption::try_from(self.migrated_transfer_fee_authority_option)
            .map_err(|_| PoolError::InvalidTransferFeeParameters.into())
    }

    pub fn get_token_authority(&self) -> Result<TokenAuthorityOption> {
        let token_authority = TokenAuthorityOption::try_from(self.token_update_authority)
            .map_err(|_| PoolError::InvalidTokenAuthorityOption)?;
        Ok(token_authority)
    }

    pub fn get_migration_quote_amount_for_config(&self) -> Result<MigrationAmount> {
        PoolConfig::get_migration_quote_amount(
            self.migration_quote_threshold,
            self.migration_fee_percentage,
        )
    }
    pub fn get_migration_quote_amount(
        migration_quote_threshold: u64,
        migration_fee_percentage: u8,
    ) -> Result<MigrationAmount> {
        let quote_amount: u64 = safe_mul_div_cast_u64(
            migration_quote_threshold,
            100.safe_sub(migration_fee_percentage.into())?,
            100,
            Rounding::Up,
        )?;
        let fee = migration_quote_threshold.safe_sub(quote_amount)?;
        Ok(MigrationAmount { quote_amount, fee })
    }

    pub fn get_migration_fee_distribution(&self) -> Result<MigrationFeeDistribution> {
        let MigrationAmount { fee, .. } = self.get_migration_quote_amount_for_config()?;

        let creator_migration_fee = safe_mul_div_cast_u64(
            fee,
            self.creator_migration_fee_percentage.into(),
            100,
            Rounding::Down,
        )?;
        let partner_migration_fee = fee.safe_sub(creator_migration_fee)?;
        Ok(MigrationFeeDistribution {
            partner_migration_fee,
            creator_migration_fee,
        })
    }

    pub fn get_swap_amount_with_buffer(
        swap_base_amount: u64,
        sqrt_start_price: u128,
        curve: &[LiquidityDistributionParameters],
    ) -> Result<u64> {
        let swap_amount_buffer = u128::from(swap_base_amount)
            .safe_mul(SWAP_BUFFER_PERCENTAGE.into())?
            .safe_div(100)?
            .safe_add(swap_base_amount.into())?;
        let max_base_amount_on_curve =
            get_base_token_for_swap(sqrt_start_price, MAX_SQRT_PRICE, curve)?;

        if U256::from(swap_amount_buffer) < max_base_amount_on_curve {
            Ok(u64::try_from(swap_amount_buffer).map_err(|_| PoolError::MathOverflow)?)
        } else {
            Ok(max_base_amount_on_curve
                .try_into()
                .map_err(|_| PoolError::MathOverflow)?)
        }
    }
    pub fn get_total_token_supply(
        swap_base_amount: u64,
        migration_base_threshold: u64,
        locked_vesting_params: &LockedVestingParams,
    ) -> Result<u64> {
        let total_circulating_amount = swap_base_amount.safe_add(migration_base_threshold)?;
        let total_locked_vesting_amount = locked_vesting_params.get_total_amount()?;
        let total_amount = total_circulating_amount.safe_add(total_locked_vesting_amount)?;
        Ok(total_amount)
    }

    pub fn get_initial_base_supply(&self) -> Result<u64> {
        if self.is_fixed_token_supply() {
            Ok(self.pre_migration_token_supply)
        } else {
            let mut curve = vec![];
            for i in 0..MAX_CURVE_POINT_CONFIG {
                if self.curve[i].liquidity == 0 {
                    break;
                }
                curve.push(self.curve[i].to_liquidity_distribution_parameters());
            }
            let swap_amount_with_buffer = PoolConfig::get_swap_amount_with_buffer(
                self.swap_base_amount,
                self.sqrt_start_price,
                &curve,
            )?;
            PoolConfig::get_total_token_supply(
                swap_amount_with_buffer,
                self.migration_base_threshold,
                &self.locked_vesting_config.to_locked_vesting_params(),
            )
        }
    }

    fn get_max_burnable_amount_post_migration(&self) -> Result<u64> {
        if self.is_fixed_token_supply() {
            Ok(self
                .pre_migration_token_supply
                .safe_sub(self.post_migration_token_supply)?)
        } else {
            Ok(u64::MAX)
        }
    }

    /// leftover is extra base token in base vault after curve is completed
    pub fn get_burnable_amount_post_migration(&self, leftover: u64) -> Result<u64> {
        let max_burnable_amount = self.get_max_burnable_amount_post_migration()?;
        Ok(max_burnable_amount.min(leftover))
    }

    pub fn is_fixed_token_supply(&self) -> bool {
        self.fixed_token_supply_flag == 1
    }

    /// legacy configs were created before the transfer fee restrictions
    pub fn is_legacy_config(&self) -> bool {
        self.version == 0
    }

    pub fn get_liquidity_distribution(&self, liquidity: u128) -> Result<LiquidityDistribution> {
        let partner_permanent_locked_liquidity = safe_mul_div_cast_u128(
            liquidity,
            self.partner_permanent_locked_liquidity_percentage.into(),
            100,
            Rounding::Down,
        )?;
        let partner_vested_liquidity = safe_mul_div_cast_u128(
            liquidity,
            self.partner_liquidity_vesting_info
                .vesting_percentage
                .into(),
            100,
            Rounding::Down,
        )?;
        let partner_liquidity = safe_mul_div_cast_u128(
            liquidity,
            self.partner_liquidity_percentage.into(),
            100,
            Rounding::Down,
        )?;
        let creator_permanent_locked_liquidity = safe_mul_div_cast_u128(
            liquidity,
            self.creator_permanent_locked_liquidity_percentage.into(),
            100,
            Rounding::Down,
        )?;
        let creator_vested_liquidity = safe_mul_div_cast_u128(
            liquidity,
            self.creator_liquidity_vesting_info
                .vesting_percentage
                .into(),
            100,
            Rounding::Down,
        )?;

        let creator_liquidity = liquidity
            .safe_sub(partner_liquidity)?
            .safe_sub(partner_permanent_locked_liquidity)?
            .safe_sub(partner_vested_liquidity)?
            .safe_sub(creator_permanent_locked_liquidity)?
            .safe_sub(creator_vested_liquidity)?;

        Ok(LiquidityDistribution {
            partner: LiquidityDistributionItem {
                unlocked_liquidity: partner_liquidity,
                permanent_locked_liquidity: partner_permanent_locked_liquidity,
                vested_liquidity: partner_vested_liquidity,
                permanent_locked_liquidity_percentage: self
                    .partner_permanent_locked_liquidity_percentage,
                liquidity_vesting_info: self.partner_liquidity_vesting_info,
            },
            creator: LiquidityDistributionItem {
                unlocked_liquidity: creator_liquidity,
                permanent_locked_liquidity: creator_permanent_locked_liquidity,
                vested_liquidity: creator_vested_liquidity,
                permanent_locked_liquidity_percentage: self
                    .creator_permanent_locked_liquidity_percentage,
                liquidity_vesting_info: self.creator_liquidity_vesting_info,
            },
        })
    }

    pub fn split_partner_and_creator_fee(&self, fee: u64) -> Result<PartnerAndCreatorSplitFee> {
        // early return
        if self.creator_trading_fee_percentage == 0 {
            return Ok(PartnerAndCreatorSplitFee {
                partner_fee: fee,
                creator_fee: 0,
            });
        }
        let creator_fee = safe_mul_div_cast_u64(
            fee,
            self.creator_trading_fee_percentage.into(),
            100,
            Rounding::Down,
        )?;
        let partner_fee = fee.safe_sub(creator_fee)?;
        Ok(PartnerAndCreatorSplitFee {
            partner_fee,
            creator_fee,
        })
    }

    pub fn split_pool_creation_fee(&self) -> Result<(u64, u64)> {
        let protocol_fee = safe_mul_div_cast_u64(
            self.pool_creation_fee,
            PROTOCOL_POOL_CREATION_FEE_PERCENT.into(),
            100,
            Rounding::Down,
        )?;
        let partner_fee = self.pool_creation_fee.safe_sub(protocol_fee)?;
        Ok((protocol_fee, partner_fee))
    }

    pub fn get_total_liquidity_locked_bps_at_n_seconds(&self, n_seconds: u64) -> Result<u16> {
        let partner_vested_locked_liquidity_bps = self
            .partner_liquidity_vesting_info
            .get_liquidity_locked_bps_at_n_seconds(n_seconds)?;
        let creator_vested_locked_liquidity_bps = self
            .creator_liquidity_vesting_info
            .get_liquidity_locked_bps_at_n_seconds(n_seconds)?;

        let partner_permanent_locked_liquidity_bps =
            u16::from(self.partner_permanent_locked_liquidity_percentage).safe_mul(100)?;
        let creator_permanent_locked_liquidity_bps =
            u16::from(self.creator_permanent_locked_liquidity_percentage).safe_mul(100)?;

        let total_locked_liquidity_bps_at_n_seconds = partner_vested_locked_liquidity_bps
            .safe_add(partner_permanent_locked_liquidity_bps)?
            .safe_add(creator_vested_locked_liquidity_bps)?
            .safe_add(creator_permanent_locked_liquidity_bps)?;

        Ok(total_locked_liquidity_bps_at_n_seconds)
    }

    fn build_damm_v2_dynamic_fee_params(&self) -> Result<Option<DammV2DynamicFeeParameters>> {
        let min_base_fee_numerator = self.get_damm_v2_migrated_pool_min_base_fee_numerator()?;

        let migrated_dynamic_fee: DammV2DynamicFee = self
            .migrated_dynamic_fee
            .try_into()
            .map_err(|_| PoolError::TypeCastFailed)?;

        match migrated_dynamic_fee {
            DammV2DynamicFee::Disable => Ok(None),
            DammV2DynamicFee::Enable => {
                if let Ok(params) = calculate_dynamic_fee_params(min_base_fee_numerator) {
                    Ok(Some(params))
                } else {
                    // log could be truncated
                    msg!("Undetermined Issues, fall back to none dynamic fee, min_base_fee_numerator: {}", min_base_fee_numerator);
                    Ok(None)
                }
            }
        }
    }

    fn build_damm_v2_base_fee_params(&self) -> Result<DammV2BaseFeeParameters> {
        let cliff_fee_numerator = to_numerator(
            self.migrated_pool_fee_bps.into(),
            damm_v2::constants::FEE_DENOMINATOR.into(),
        )?;
        let base_fee_mode: DammV2BaseFeeMode = self
            .migrated_pool_base_fee_mode
            .try_into()
            .map_err(|_| PoolError::TypeCastFailed)?;

        // 30 length
        // https://github.com/MeteoraAg/damm-v2/blob/f36db1b7ae2b465bf3fd773594bd62528c3d51cd/programs/cp-amm/src/params/fee_parameters.rs#L25
        let mut data = Vec::with_capacity(30);

        match base_fee_mode {
            DammV2BaseFeeMode::FeeTimeSchedulerExponential
            | DammV2BaseFeeMode::FeeTimeSchedulerLinear => {
                DammV2BorshFeeTimeScheduler {
                    base_fee_mode: self.migrated_pool_base_fee_mode,
                    cliff_fee_numerator,
                    // Old behavior is fixed fee bps for migrated pool
                    ..Default::default()
                }
                .serialize(&mut data)?;
            }
            DammV2BaseFeeMode::FeeMarketCapSchedulerExponential
            | DammV2BaseFeeMode::FeeMarketCapSchedulerLinear => {
                let MigratedPoolMarketCapFeeSchedulerParams {
                    number_of_period,
                    sqrt_price_step_bps,
                    scheduler_expiration_duration,
                    reduction_factor,
                } = MigratedPoolMarketCapFeeSchedulerParams::try_from_slice(
                    &self.migrated_pool_base_fee_bytes,
                )?;

                DammV2BorshFeeMarketCapScheduler {
                    base_fee_mode: self.migrated_pool_base_fee_mode,
                    cliff_fee_numerator,
                    number_of_period,
                    sqrt_price_step_bps: sqrt_price_step_bps.into(),
                    scheduler_expiration_duration,
                    reduction_factor,
                }
                .serialize(&mut data)?;
            }
            _ => {
                // Shall be unreachable since we have validated during initialization
                return Err(PoolError::UndeterminedError.into());
            }
        };

        Ok(DammV2BaseFeeParameters {
            data: data.try_into().map_err(|_| PoolError::UndeterminedError)?,
        })
    }

    fn get_damm_v2_migrated_pool_min_base_fee_numerator(&self) -> Result<u64> {
        let base_fee_mode: DammV2BaseFeeMode = self
            .migrated_pool_base_fee_mode
            .try_into()
            .map_err(|_| PoolError::TypeCastFailed)?;

        match base_fee_mode {
            DammV2BaseFeeMode::FeeTimeSchedulerExponential
            | DammV2BaseFeeMode::FeeTimeSchedulerLinear => {
                // We do not support fee time scheduler params. It's fixed fee bps.
                let base_fee_numerator = to_numerator(
                    self.migrated_pool_fee_bps.into(),
                    damm_v2::constants::FEE_DENOMINATOR.into(),
                )?;
                Ok(base_fee_numerator)
            }
            DammV2BaseFeeMode::FeeMarketCapSchedulerExponential
            | DammV2BaseFeeMode::FeeMarketCapSchedulerLinear => {
                let MigratedPoolMarketCapFeeSchedulerParams {
                    number_of_period,
                    sqrt_price_step_bps,
                    scheduler_expiration_duration,
                    reduction_factor,
                } = MigratedPoolMarketCapFeeSchedulerParams::try_from_slice(
                    &self.migrated_pool_base_fee_bytes,
                )?;
                // cliff fee numerator
                let cliff_fee_numerator = to_numerator(
                    self.migrated_pool_fee_bps.into(),
                    damm_v2::constants::FEE_DENOMINATOR.into(),
                )?;

                let market_cap_fee_scheduler = DammV2PodAlignedFeeMarketCapScheduler(
                    damm_v2::accounts::PodAlignedFeeMarketCapScheduler {
                        cliff_fee_numerator,
                        base_fee_mode: self.migrated_pool_base_fee_mode,
                        number_of_period,
                        sqrt_price_step_bps: sqrt_price_step_bps.into(),
                        scheduler_expiration_duration,
                        reduction_factor,
                        padding: [0; 5],
                    },
                );

                Ok(market_cap_fee_scheduler.get_min_base_fee_numerator()?)
            }
            _ => {
                // Shall be unreachable since we have validated during initialization
                Err(PoolError::UndeterminedError.into())
            }
        }
    }

    pub fn build_damm_v2_pool_fee_params(&self) -> Result<DammV2PoolFeeParameters> {
        let base_fee = self.build_damm_v2_base_fee_params()?;

        let dynamic_fee = self.build_damm_v2_dynamic_fee_params()?;

        let pool_fees = DammV2PoolFeeParameters {
            base_fee,
            dynamic_fee,
            compounding_fee_bps: self.migrated_compounding_fee_bps,
            padding: 0,
        };

        Ok(pool_fees)
    }

    pub fn is_first_swap_with_min_fee_enabled(&self) -> bool {
        self.enable_first_swap_with_min_fee == 1
    }
}

pub struct PartnerAndCreatorSplitFee {
    pub partner_fee: u64,
    pub creator_fee: u64,
}

// damm v1 dont has vesting
pub struct LiquidityDistributionDammv1 {
    pub partner_locked_liquidity: u64,
    pub partner_liquidity: u64,
    pub creator_locked_liquidity: u64,
    pub creator_liquidity: u64,
}

pub struct LiquidityDistribution {
    pub partner: LiquidityDistributionItem,
    pub creator: LiquidityDistributionItem,
}

impl LiquidityDistribution {
    pub fn to_liquidity_distribution_damm_v1(&self) -> Result<LiquidityDistributionDammv1> {
        let partner_locked_liquidity = self.partner.permanent_locked_liquidity.safe_cast()?;
        let partner_liquidity = self.partner.unlocked_liquidity.safe_cast()?;
        let creator_locked_liquidity = self.creator.permanent_locked_liquidity.safe_cast()?;
        let creator_liquidity = self.creator.unlocked_liquidity.safe_cast()?;
        Ok(LiquidityDistributionDammv1 {
            partner_locked_liquidity,
            partner_liquidity,
            creator_locked_liquidity,
            creator_liquidity,
        })
    }
}

pub struct LiquidityDistributionItem {
    pub unlocked_liquidity: u128,
    pub permanent_locked_liquidity: u128,
    pub vested_liquidity: u128,
    pub permanent_locked_liquidity_percentage: u8,
    pub liquidity_vesting_info: LiquidityVestingInfo,
}

impl LiquidityDistributionItem {
    pub fn get_total_liquidity(&self) -> Result<u128> {
        Ok(self
            .unlocked_liquidity
            .safe_add(self.permanent_locked_liquidity)?
            .safe_add(self.vested_liquidity)?)
    }

    pub fn get_total_locked_liquidity(&self) -> Result<u128> {
        Ok(self
            .permanent_locked_liquidity
            .safe_add(self.vested_liquidity)?)
    }

    pub fn get_damm_v2_vesting_parameters(
        &self,
        current_timestamp: u64,
    ) -> Result<damm_v2::types::VestingParameters> {
        self.liquidity_vesting_info
            .get_damm_v2_vesting_parameters(self.vested_liquidity, current_timestamp)
    }

    pub fn adjust_liquidity(&mut self, adjusted_total_liquidity: u128) -> Result<()> {
        let vesting_percentage = self.liquidity_vesting_info.vesting_percentage;
        let total_locked_percentage =
            vesting_percentage.safe_add(self.permanent_locked_liquidity_percentage)?;

        if total_locked_percentage == 0 {
            // both vesting_percentage and permanent_locked_liquidity_percentage are equal zero
            self.unlocked_liquidity = adjusted_total_liquidity;
            self.permanent_locked_liquidity = 0;
            self.vested_liquidity = 0;
        } else {
            let unlocked_liquidity = adjusted_total_liquidity.min(self.unlocked_liquidity);
            let liquidity_subject_to_lock =
                adjusted_total_liquidity.safe_sub(unlocked_liquidity)?;

            let vested_liquidity = safe_mul_div_cast_u128(
                liquidity_subject_to_lock,
                vesting_percentage.into(),
                total_locked_percentage.into(),
                Rounding::Down,
            )?;

            let permanent_locked_liquidity =
                liquidity_subject_to_lock.safe_sub(vested_liquidity)?;

            self.unlocked_liquidity = unlocked_liquidity;
            self.permanent_locked_liquidity = permanent_locked_liquidity;
            self.vested_liquidity = vested_liquidity;
            // is this fine to dont re-calculate permanent_locked_liquidity_percentage and vesting_percentage?
        }

        Ok(())
    }
}

pub struct MigrationAmount {
    pub quote_amount: u64,
    pub fee: u64,
}

// TODO, do we need a haircut for protocol?
pub struct MigrationFeeDistribution {
    pub partner_migration_fee: u64,
    pub creator_migration_fee: u64,
}
