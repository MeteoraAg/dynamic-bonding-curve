use crate::{
    bits::bitmask_max,
    state::operator::{Operator, OperatorPermission},
};

#[test]
fn test_initialize_with_full_permission() {
    let permission: u128 = bitmask_max(OperatorPermission::VARIANT_COUNT);
    assert_eq!(permission, 0b111111);

    let operator = Operator {
        permission,
        ..Default::default()
    };

    assert!(operator.is_permission_allow(OperatorPermission::ZapProtocolFee));

    assert!(operator.is_permission_allow(OperatorPermission::ClaimProtocolFee));

    assert!(operator.is_permission_allow(OperatorPermission::CreateTokenBadge));

    assert!(operator.is_permission_allow(OperatorPermission::CloseTokenBadge));

    assert!(operator.is_permission_allow(OperatorPermission::RevokeTransferHook));

    assert!(operator.is_permission_allow(OperatorPermission::MigrateMeteoraDammToDammV2));
}

#[test]
fn test_is_permission_not_allow() {
    let operator = Operator {
        permission: 0b01,
        ..Default::default()
    };
    assert!(!operator.is_permission_allow(OperatorPermission::ZapProtocolFee));

    let operator = Operator {
        permission: 0b10,
        ..Default::default()
    };
    assert!(!operator.is_permission_allow(OperatorPermission::ClaimProtocolFee));
}
