use anchor_lang::prelude::*;

use crate::PoolError;

#[derive(AnchorSerialize, AnchorDeserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum AccountsType {
    TransferHookBase,
    TransferHookBaseReferral,
}

#[derive(AnchorSerialize, AnchorDeserialize, Debug, Clone)]
pub struct RemainingAccountsSlice {
    pub accounts_type: AccountsType,
    pub length: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Debug, Clone, Default)]
pub struct TransferHookAccountsInfo {
    pub slices: Vec<RemainingAccountsSlice>,
}

#[derive(Debug, Default)]
pub struct ParsedRemainingAccounts<'a, 'info> {
    pub transfer_hook_base: Option<&'a [AccountInfo<'info>]>,
    pub transfer_hook_base_referral: Option<&'a [AccountInfo<'info>]>,
}

pub fn parse_transfer_hook_accounts<'a, 'info>(
    remaining_accounts: &mut &'a [AccountInfo<'info>],
    remaining_accounts_slice: &[RemainingAccountsSlice],
    valid_accounts_type_list: &[AccountsType],
) -> Result<ParsedRemainingAccounts<'a, 'info>> {
    let mut parsed_transfer_hook_accounts = ParsedRemainingAccounts::default();

    for slice in remaining_accounts_slice {
        require!(
            valid_accounts_type_list.contains(&slice.accounts_type),
            PoolError::InvalidRemainingAccountSliceType
        );

        if slice.length == 0 {
            continue;
        }

        let length = slice.length as usize;
        require!(
            remaining_accounts.len() >= length,
            PoolError::InvalidRemainingAccountsLength
        );

        let accounts = &remaining_accounts[..length];
        *remaining_accounts = &remaining_accounts[length..];

        match slice.accounts_type {
            AccountsType::TransferHookBase => {
                require!(
                    parsed_transfer_hook_accounts.transfer_hook_base.is_none(),
                    PoolError::DuplicatedRemainingAccountTypes
                );
                parsed_transfer_hook_accounts.transfer_hook_base = Some(accounts);
            }
            AccountsType::TransferHookBaseReferral => {
                require!(
                    parsed_transfer_hook_accounts
                        .transfer_hook_base_referral
                        .is_none(),
                    PoolError::DuplicatedRemainingAccountTypes
                );
                parsed_transfer_hook_accounts.transfer_hook_base_referral = Some(accounts);
            }
        }
    }

    Ok(parsed_transfer_hook_accounts)
}

/// Splits off the event authority and the program when the client passes them as the first two
/// remaining accounts, in that order, the position that `#[event_cpi]` gives them. Returns `None`
/// and the unchanged accounts when the first remaining account isn't the event authority, e.g. for
/// a client built before the circuit breaker. Fails with `ConstraintAddress` when the event
/// authority is first and the second account is missing or isn't the program
pub fn strip_leading_event_cpi_accounts<'a, 'info>(
    remaining_accounts: &'a [AccountInfo<'info>],
) -> Result<(Option<&'a AccountInfo<'info>>, &'a [AccountInfo<'info>])> {
    match remaining_accounts {
        [event_authority, rest @ ..]
            if event_authority.key.eq(&crate::EVENT_AUTHORITY_AND_BUMP.0) =>
        {
            match rest {
                [program, rest @ ..] if program.key.eq(&crate::ID) => {
                    Ok((Some(event_authority), rest))
                }
                _ => err!(ErrorCode::ConstraintAddress),
            }
        }
        _ => Ok((None, remaining_accounts)),
    }
}
