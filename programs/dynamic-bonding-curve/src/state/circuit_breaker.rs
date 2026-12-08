use anchor_lang::prelude::*;
use derive_variant_count::VariantCount;
use num_enum::{IntoPrimitive, TryFromPrimitive};
use static_assertions::const_assert_eq;

/// Groups of user endpoints that the circuit breaker disables together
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
    VariantCount,
)]
pub enum ActionGroup {
    /// `swap`, `swap2`, `swap2_with_transfer_hook`
    Swap,
    /// `initialize_virtual_pool_with_spl_token`, `initialize_virtual_pool_with_token2022`,
    /// `initialize_virtual_pool_with_token2022_transfer_hook`
    CreatePool,
    /// `create_config`, `create_config_with_transfer_hook`, `create_config2`,
    /// `create_config2_with_transfer_hook`
    CreateConfig,
    /// `claim_trading_fee`, `claim_trading_fee2`, `claim_creator_trading_fee`,
    /// `claim_creator_trading_fee2`, `claim_partner_pool_creation_fee`, `claim_protocol_fee2`
    ClaimFee,
    /// `partner_withdraw_surplus`, `creator_withdraw_surplus`, `withdraw_leftover`,
    /// `withdraw_migration_fee`
    Withdraw,
    /// `create_locker`, `migration_meteora_damm_create_metadata`, `migrate_meteora_damm`,
    /// `migrate_meteora_damm_lock_lp_token`, `migrate_meteora_damm_claim_lp_token`,
    /// `migration_damm_v2`
    Migration,
    /// `create_virtual_pool_metadata`, `transfer_pool_creator`, `create_partner_metadata`
    PartnerAndCreatorManagement,
}

/// Global circuit breaker, stored in the event authority ([crate::EVENT_AUTHORITY_AND_BUMP]).
/// User endpoints with `#[event_cpi]` always check it. The other user endpoints check it only when
/// the event authority is passed. `create_locker`, `migrate_meteora_damm`,
/// `migrate_meteora_damm_lock_lp_token` and `migrate_meteora_damm_claim_lp_token` take the event
/// authority and the program as optional accounts after their other accounts. `migration_damm_v2`
/// and `claim_protocol_fee2` take them as their first two remaining accounts, the event authority
/// first. Endpoints that only an admin or an operator can call don't check it, and neither does
/// the deprecated `migration_damm_v2_create_metadata`, whose handler does nothing
///
/// `disabled_actions` is set only by `initialize_circuit_breaker`. To change it, the operator closes
/// the circuit breaker and initializes it again, which can be done in one transaction.
///
/// To enable every action, the operator can simply close the circuit breaker
#[account(zero_copy)]
#[derive(InitSpace, Debug, Default)]
pub struct CircuitBreaker {
    /// Bitmask of disabled [ActionGroup]s, a set bit disables the group.
    pub disabled_actions: u64,
    pub padding: [u64; 7],
}

const_assert_eq!(CircuitBreaker::INIT_SPACE, 64);

impl CircuitBreaker {
    pub fn is_action_enabled(&self, action: ActionGroup) -> bool {
        self.disabled_actions & (1u64 << Into::<u8>::into(action)) == 0
    }
}
