//! Error module includes error messages and codes of the program
use anchor_lang::prelude::*;

/// Error messages and codes of the program
#[error_code]
#[derive(PartialEq)]
pub enum PoolError {
    #[msg("Math operation overflow")]
    MathOverflow,

    #[msg("Invalid fee setup")]
    InvalidFee,

    #[msg("Exceeded slippage tolerance")]
    ExceededSlippage,

    #[msg("Exceeded max fee bps")]
    ExceedMaxFeeBps,

    #[msg("Invalid admin")]
    InvalidAdmin,

    #[msg("Amount is zero")]
    AmountIsZero,

    #[msg("Type cast error")]
    TypeCastFailed,

    #[msg("Invalid activation type")]
    InvalidActivationType,

    #[msg("Invalid quote mint")]
    InvalidQuoteMint,

    #[msg("Invalid collect fee mode")]
    InvalidCollectFeeMode,

    #[msg("Invalid migration fee option")]
    InvalidMigrationFeeOption,

    #[msg("Invalid input")]
    InvalidInput,

    #[msg("Not enough liquidity")]
    NotEnoughLiquidity,

    #[msg("Pool is completed")]
    PoolIsCompleted,

    #[msg("Pool is incompleted")]
    PoolIsIncompleted,

    #[msg("Invalid migration option")]
    InvalidMigrationOption,

    #[msg("Invalid token decimals")]
    InvalidTokenDecimals,

    #[msg("Invalid token type")]
    InvalidTokenType,

    #[msg("Invalid fee percentage")]
    InvalidFeePercentage,

    #[msg("Invalid quote threshold")]
    InvalidQuoteThreshold,

    #[msg("Invalid token supply")]
    InvalidTokenSupply,

    #[msg("Invalid curve")]
    InvalidCurve,

    #[msg("Not permit to do this action")]
    NotPermitToDoThisAction,

    #[msg("Invalid owner account")]
    InvalidOwnerAccount,

    #[msg("Invalid config account")]
    InvalidConfigAccount,

    #[msg("Surplus has been withdraw")]
    SurplusHasBeenWithdraw,

    #[msg("Leftover has been withdraw")]
    LeftoverHasBeenWithdraw,

    /// deprecated
    #[msg("Total base token is exceeded max supply")]
    TotalBaseTokenExceedMaxSupply,

    #[msg("Unsupport native mint token 2022")]
    UnsupportNativeMintToken2022,

    #[msg("Insufficient liquidity for migration")]
    InsufficientLiquidityForMigration,

    #[msg("Missing pool config in remaining account")]
    MissingPoolConfigInRemainingAccount,

    #[msg("Invalid vesting parameters")]
    InvalidVestingParameters,

    #[msg("Invalid leftover address")]
    InvalidLeftoverAddress,

    #[msg("Liquidity in bonding curve is insufficient")]
    InsufficientLiquidity,

    #[msg("Invalid fee scheduler")]
    InvalidFeeScheduler,

    #[msg("Invalid creator trading fee percentage")]
    InvalidCreatorTradingFeePercentage,

    #[msg("Invalid new creator")]
    InvalidNewCreator,

    #[msg("Invalid token authority option")]
    InvalidTokenAuthorityOption,

    #[msg("Invalid account for the instruction")]
    InvalidAccount,

    #[msg("Invalid migrator fee percentage")]
    InvalidMigratorFeePercentage,

    #[msg("Migration fee has been withdraw")]
    MigrationFeeHasBeenWithdraw,

    #[msg("Invalid base fee mode")]
    InvalidBaseFeeMode,

    #[msg("Invalid fee rate limiter")]
    InvalidFeeRateLimiter,

    #[msg("Fail to validate single swap instruction in rate limiter")]
    FailToValidateSingleSwapInstruction,

    #[msg("Invalid migrated pool fee params")]
    InvalidMigratedPoolFee,

    #[msg("Undertermined error")]
    UndeterminedError,

    /// deprecated
    #[msg("Rate limiter not supported")]
    RateLimiterNotSupported,

    #[msg("Amount left is not zero")]
    AmountLeftIsNotZero,

    /// deprecated
    #[msg("Next sqrt price is smaller than start sqrt price")]
    NextSqrtPriceIsSmallerThanStartSqrtPrice,

    #[msg("Invalid min base fee")]
    InvalidMinBaseFee,

    #[msg("Account invariant violation")]
    AccountInvariantViolation,

    #[msg("Invalid pool creation fee")]
    InvalidPoolCreationFee,

    #[msg("Pool creation fee has been claimed")]
    PoolCreationFeeHasBeenClaimed,

    #[msg("Not permit to do this action")]
    Unauthorized,

    #[msg("Pool creation fee is zero")]
    ZeroPoolCreationFee,

    #[msg("Invalid migration locked liquidity")]
    InvalidMigrationLockedLiquidity,

    #[msg("Invalid fee market cap scheduler")]
    InvalidFeeMarketCapScheduler,

    /// deprecated
    #[msg("Fail to validate first swap with minimum fee")]
    FirstSwapValidationFailed,

    /// deprecated
    #[msg("Incorrect ATA")]
    IncorrectATA,

    #[msg("Pool has insufficient lamports to perform the operation")]
    InsufficientPoolLamports,

    #[msg("Invalid permission")]
    InvalidPermission,

    /// deprecated
    #[msg("Invalid withdraw protocol fee zap accounts")]
    InvalidWithdrawProtocolFeeZapAccounts,

    /// deprecated
    #[msg("SOL,USDC protocol fee cannot be withdrawn via zap")]
    MintRestrictedFromZap,

    /// deprecated
    #[msg("Invalid zap out parameters")]
    InvalidZapOutParameters,

    /// deprecated
    #[msg("CPI disabled")]
    CpiDisabled,

    /// deprecated
    #[msg("Missing zap out instruction")]
    MissingZapOutInstruction,

    /// deprecated
    #[msg("Invalid zap accounts")]
    InvalidZapAccounts,

    #[msg("Invalid compounding parameters")]
    InvalidCompoundingParameters,

    #[msg("Invalid claim protocol fee accounts")]
    InvalidClaimProtocolFeeAccounts,

    #[msg("Invalid instructions sysvar account")]
    InvalidInstructionsSysvar,

    #[msg("Invalid remaining accounts length")]
    InvalidRemainingAccountsLength,

    #[msg("Missing remaining account for transfer hook")]
    MissingRemainingAccountForTransferHook,

    #[msg("No transfer hook program")]
    NoTransferHookProgram,

    #[msg("Duplicated remaining account types")]
    DuplicatedRemainingAccountTypes,

    #[msg("Invalid transfer hook program")]
    InvalidTransferHookProgram,

    #[msg("Invalid pool account")]
    InvalidPoolAccount,

    #[msg("Pool type does not match instruction")]
    PoolTypeMismatch,

    #[msg("Invalid remaining account slice type for this instruction")]
    InvalidRemainingAccountSliceType,

    #[msg("Deprecated base fee mode")]
    DeprecatedBaseFeeMode,

    /// deprecated
    #[msg("Cannot create token badge on supported mint")]
    CannotCreateTokenBadgeOnSupportedMint,

    #[msg("Invalid token badge")]
    InvalidTokenBadge,

    #[msg("Quote mint has a non zero transfer fee or a live transfer fee config authority")]
    QuoteMintHasNonZeroTransferFee,

    #[msg("Deprecated migration option")]
    DeprecatedMigrationOption,

    #[msg("Transfer fee inverse calculation is incorrect")]
    FeeInverseIsIncorrect,

    #[msg("Invalid transfer fee parameters")]
    InvalidTransferFeeParameters,

    #[msg("Required input amount exceeds the provided amount in")]
    ExceededInputAmount,

    #[msg("Invalid fee claimer")]
    InvalidFeeClaimer,

    #[msg("Rent receiver must be the admin")]
    InvalidRentReceiver,

    #[msg("Deprecated endpoint")]
    DeprecatedEndpoint,

    #[msg("Action is disabled by the circuit breaker")]
    ActionDisabled,
}
