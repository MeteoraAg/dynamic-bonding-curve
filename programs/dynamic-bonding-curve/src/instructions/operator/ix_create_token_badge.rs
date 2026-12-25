use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;

use crate::{
    constants::seeds::TOKEN_BADGE_PREFIX,
    state::{Operator, TokenBadge},
};

#[event_cpi]
#[derive(Accounts)]
pub struct CreateTokenBadgeCtx<'info> {
    #[account(
        init,
        payer = payer,
        seeds = [
            TOKEN_BADGE_PREFIX,
            token_mint.key().as_ref()
        ],
        bump,
        space = 8 + TokenBadge::INIT_SPACE
    )]
    pub token_badge: AccountLoader<'info, TokenBadge>,

    pub token_mint: Box<InterfaceAccount<'info, Mint>>,

    pub operator: AccountLoader<'info, Operator>,

    /// Operator
    pub signer: Signer<'info>,

    #[account(mut)]
    pub payer: Signer<'info>,

    pub system_program: Program<'info, System>,
}
