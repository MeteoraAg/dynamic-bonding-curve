use std::ops::BitAnd;

use anchor_lang::prelude::*;
use derive_variant_count::VariantCount;
use num_enum::{IntoPrimitive, TryFromPrimitive};
use static_assertions::const_assert_eq;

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
pub enum OperatorPermission {
    ClaimProtocolFee, // 0
    #[deprecated]
    ZapProtocolFee, // 1
    #[deprecated]
    CreateTokenBadge, // 2
    CloseTokenBadge,  // 3
    RevokeTransferHook, // 4
    MigrateMeteoraDammToDammV2, // 5
}

#[account(zero_copy)]
#[derive(InitSpace, Debug, Default)]
pub struct Operator {
    pub whitelisted_address: Pubkey,
    pub permission: u128,
    pub padding: [u64; 2], // padding for future use
}

const_assert_eq!(Operator::INIT_SPACE, 64);

impl Operator {
    pub fn initialize(&mut self, whitelisted_address: Pubkey, permission: u128) {
        self.whitelisted_address = whitelisted_address;
        self.permission = permission;
    }

    pub fn is_permission_allow(&self, permission: OperatorPermission) -> bool {
        let result: u128 = self
            .permission
            .bitand(1u128 << Into::<u8>::into(permission));
        result != 0
    }

    pub fn permission_names(permission: u128) -> Vec<OperatorPermission> {
        (0..OperatorPermission::VARIANT_COUNT as u8)
            .filter(|bit| permission & (1u128 << bit) != 0)
            .filter_map(|bit| OperatorPermission::try_from(bit).ok())
            .collect()
    }
}
