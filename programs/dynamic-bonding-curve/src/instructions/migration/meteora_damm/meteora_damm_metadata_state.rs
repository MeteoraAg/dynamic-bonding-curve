use crate::{safe_math::SafeMath, PoolError};
use anchor_lang::prelude::*;
use static_assertions::const_assert_eq;

#[account(zero_copy)]
#[derive(InitSpace, Debug)]
pub struct MeteoraDammMigrationMetadata {
    /// pool
    pub virtual_pool: Pubkey,
    /// !!! BE CAREFUL to use tombstone field, previous is pool creator
    pub padding_0: [u8; 32],
    /// partner
    pub partner: Pubkey,
    /// lp mint
    pub lp_mint: Pubkey,
    /// partner locked liquidity
    pub partner_locked_liquidity: u64,
    /// partner liquidity
    pub partner_liquidity: u64,
    /// creator locked liquidity
    pub creator_locked_liquidity: u64,
    /// creator liquidity
    pub creator_liquidity: u64,
    /// padding
    pub _padding_0: u8,
    /// flag to check whether liquidity token is locked for creator
    pub creator_locked_status: u8,
    /// flag to check whether liquidity token is locked for partner
    pub partner_locked_status: u8,
    /// flag to check whether creator has claimed liquidity token
    pub creator_claim_status: u8,
    /// flag to check whether partner has claimed liquidity token
    pub partner_claim_status: u8,
    /// Reserve
    pub _padding: [u8; 107],
}
const_assert_eq!(MeteoraDammMigrationMetadata::INIT_SPACE, 272);

impl MeteoraDammMigrationMetadata {
    pub fn claim_as_creator(&mut self) -> Result<u64> {
        require!(
            !self.is_creator_claim_liquidity(),
            PoolError::NotPermitToDoThisAction
        );
        require!(
            self.creator_liquidity != 0,
            PoolError::NotPermitToDoThisAction
        );

        self.set_creator_claim_status();

        Ok(self.creator_liquidity)
    }

    pub fn claim_as_partner(&mut self) -> Result<u64> {
        require!(
            !self.is_partner_claim_liquidity(),
            PoolError::NotPermitToDoThisAction
        );
        require!(
            self.partner_liquidity != 0,
            PoolError::NotPermitToDoThisAction
        );

        self.set_partner_claim_status();

        Ok(self.partner_liquidity)
    }

    pub fn claim_as_self_partnered_creator(&mut self) -> Result<u64> {
        require!(
            !self.is_creator_claim_liquidity() && !self.is_partner_claim_liquidity(),
            PoolError::NotPermitToDoThisAction
        );

        let liquidity_token_to_claim = self.partner_liquidity.safe_add(self.creator_liquidity)?;
        require!(
            liquidity_token_to_claim != 0,
            PoolError::NotPermitToDoThisAction
        );

        self.set_creator_claim_status();
        self.set_partner_claim_status();

        Ok(liquidity_token_to_claim)
    }

    pub fn set_creator_claim_status(&mut self) {
        self.creator_claim_status = 1;
    }

    pub fn set_partner_claim_status(&mut self) {
        self.partner_claim_status = 1;
    }

    pub fn is_creator_liquidity_locked(&self) -> bool {
        self.creator_locked_status == 1
    }

    pub fn is_partner_liquidity_locked(&self) -> bool {
        self.partner_locked_status == 1
    }

    pub fn is_creator_claim_liquidity(&self) -> bool {
        self.creator_claim_status == 1
    }

    pub fn is_partner_claim_liquidity(&self) -> bool {
        self.partner_claim_status == 1
    }
}
