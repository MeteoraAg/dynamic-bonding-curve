use anchor_lang::prelude::*;

use crate::{
    event::EvtMigrateMeteoraDammToDammV2,
    instructions::migration::*,
    state::{MigrationOption, Operator},
};

#[event_cpi]
#[derive(Accounts)]
pub struct MigrateMeteoraDammToDammV2Ctx<'info> {
    pub operator: AccountLoader<'info, Operator>,

    pub signer: Signer<'info>,

    pub migrate_damm_v2: MigrateDammV2Ctx<'info>,
}

/// Migrates a pool whose config targets DAMM v1 to DAMM v2, because DAMM v1 no longer allows pool creation
///
/// The first remaining account is the DAMM v2 config key for the `migration_fee_option` of the pool's config
pub fn handle_migrate_meteora_damm_to_damm_v2<'info>(
    ctx: Context<'info, MigrateMeteoraDammToDammV2Ctx<'info>>,
) -> Result<()> {
    let virtual_pool = ctx.accounts.migrate_damm_v2.virtual_pool.key();
    let config = ctx.accounts.migrate_damm_v2.config.key();
    let damm_v2_pool = ctx.accounts.migrate_damm_v2.pool.key();

    handle_migrate_damm_v2(
        Context::new(
            ctx.program_id,
            &mut ctx.accounts.migrate_damm_v2,
            ctx.remaining_accounts,
            ctx.bumps.migrate_damm_v2,
        ),
        MigrationOption::MeteoraDamm,
    )?;

    emit_cpi!(EvtMigrateMeteoraDammToDammV2 {
        virtual_pool,
        config,
        damm_v2_pool,
        operator: ctx.accounts.signer.key(),
    });

    Ok(())
}
