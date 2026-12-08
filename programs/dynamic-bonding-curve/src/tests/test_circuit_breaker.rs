use anchor_lang::prelude::*;

use crate::{
    remaining_accounts::strip_leading_event_cpi_accounts,
    state::{ActionGroup, CircuitBreaker},
};

const ALL_ACTION_GROUPS: [ActionGroup; ActionGroup::VARIANT_COUNT] = [
    ActionGroup::Swap,
    ActionGroup::CreatePool,
    ActionGroup::CreateConfig,
    ActionGroup::ClaimFee,
    ActionGroup::Withdraw,
    ActionGroup::Migration,
    ActionGroup::PartnerAndCreatorManagement,
];

#[test]
fn test_is_action_enabled() {
    let circuit_breaker = CircuitBreaker::default();
    for action in ALL_ACTION_GROUPS {
        assert!(circuit_breaker.is_action_enabled(action));
    }

    for disabled in ALL_ACTION_GROUPS {
        let circuit_breaker = CircuitBreaker {
            disabled_actions: 1u64 << Into::<u8>::into(disabled),
            ..Default::default()
        };
        for action in ALL_ACTION_GROUPS {
            assert_eq!(
                circuit_breaker.is_action_enabled(action),
                action != disabled
            );
        }
    }

    let circuit_breaker = CircuitBreaker {
        disabled_actions: u64::MAX,
        ..Default::default()
    };
    for action in ALL_ACTION_GROUPS {
        assert!(!circuit_breaker.is_action_enabled(action));
    }
}

// The bit of a group is stored in the on-chain bitmask, so it must never change.
#[test]
fn test_action_group_bits_are_stable() {
    assert_eq!(ActionGroup::Swap as u8, 0);
    assert_eq!(ActionGroup::CreatePool as u8, 1);
    assert_eq!(ActionGroup::CreateConfig as u8, 2);
    assert_eq!(ActionGroup::ClaimFee as u8, 3);
    assert_eq!(ActionGroup::Withdraw as u8, 4);
    assert_eq!(ActionGroup::Migration as u8, 5);
    assert_eq!(ActionGroup::PartnerAndCreatorManagement as u8, 6);
    assert_eq!(ActionGroup::VARIANT_COUNT, 7);
}

/// How an endpoint of `lib.rs` is expected to check the circuit breaker
#[derive(Debug, PartialEq)]
enum Check {
    /// `check_circuit_breaker` with this group, on the `event_authority` account that
    /// `#[event_cpi]` adds. The account is required, so the check always runs
    EventCpiAccount(&'static str),
    /// `check_optional_circuit_breaker` with this group, on the event authority when the first two
    /// remaining accounts are the event authority and the program. The check is skipped otherwise
    RemainingAccount(&'static str),
    /// `check_optional_account_circuit_breaker` with this group, on the optional `event_authority`
    /// account. The check is skipped when the client leaves it out
    OptionalAccount(&'static str),
    /// Endpoints that only an admin or an operator can call are never disabled. The deprecated
    /// `migration_damm_v2_create_metadata` isn't checked either, because its handler does nothing
    Never,
}

const EXPECTED_CHECKS: &[(&str, Check)] = &[
    ("create_operator_account", Check::Never),
    ("close_operator_account", Check::Never),
    ("close_claim_protocol_fee_operator", Check::Never),
    ("claim_protocol_pool_creation_fee", Check::Never),
    ("create_token_badge", Check::Never),
    ("close_token_badge", Check::Never),
    ("revoke_transfer_hook", Check::Never),
    ("claim_protocol_fee2", Check::RemainingAccount("ClaimFee")),
    (
        "create_partner_metadata",
        Check::EventCpiAccount("PartnerAndCreatorManagement"),
    ),
    ("create_config", Check::EventCpiAccount("CreateConfig")),
    (
        "create_config_with_transfer_hook",
        Check::EventCpiAccount("CreateConfig"),
    ),
    ("create_config2", Check::EventCpiAccount("CreateConfig")),
    (
        "create_config2_with_transfer_hook",
        Check::EventCpiAccount("CreateConfig"),
    ),
    ("claim_trading_fee", Check::EventCpiAccount("ClaimFee")),
    ("claim_trading_fee2", Check::EventCpiAccount("ClaimFee")),
    (
        "claim_partner_pool_creation_fee",
        Check::EventCpiAccount("ClaimFee"),
    ),
    (
        "partner_withdraw_surplus",
        Check::EventCpiAccount("Withdraw"),
    ),
    (
        "initialize_virtual_pool_with_spl_token",
        Check::EventCpiAccount("CreatePool"),
    ),
    (
        "initialize_virtual_pool_with_token2022",
        Check::EventCpiAccount("CreatePool"),
    ),
    (
        "initialize_virtual_pool_with_token2022_transfer_hook",
        Check::EventCpiAccount("CreatePool"),
    ),
    (
        "create_virtual_pool_metadata",
        Check::EventCpiAccount("PartnerAndCreatorManagement"),
    ),
    (
        "claim_creator_trading_fee",
        Check::EventCpiAccount("ClaimFee"),
    ),
    (
        "claim_creator_trading_fee2",
        Check::EventCpiAccount("ClaimFee"),
    ),
    (
        "creator_withdraw_surplus",
        Check::EventCpiAccount("Withdraw"),
    ),
    (
        "transfer_pool_creator",
        Check::EventCpiAccount("PartnerAndCreatorManagement"),
    ),
    ("withdraw_migration_fee", Check::EventCpiAccount("Withdraw")),
    ("swap", Check::EventCpiAccount("Swap")),
    ("swap2", Check::EventCpiAccount("Swap")),
    ("swap2_with_transfer_hook", Check::EventCpiAccount("Swap")),
    ("create_locker", Check::OptionalAccount("Migration")),
    ("withdraw_leftover", Check::EventCpiAccount("Withdraw")),
    (
        "migration_meteora_damm_create_metadata",
        Check::EventCpiAccount("Migration"),
    ),
    ("migrate_meteora_damm", Check::OptionalAccount("Migration")),
    (
        "migrate_meteora_damm_lock_lp_token",
        Check::OptionalAccount("Migration"),
    ),
    (
        "migrate_meteora_damm_claim_lp_token",
        Check::OptionalAccount("Migration"),
    ),
    ("migration_damm_v2_create_metadata", Check::Never),
    ("migration_damm_v2", Check::RemainingAccount("Migration")),
    ("initialize_circuit_breaker", Check::Never),
    ("close_circuit_breaker", Check::Never),
];

/// Returns each endpoint of the `#[program]` module with the attributes written directly above it.
/// Doc comments between the attributes are skipped
fn program_endpoints() -> Vec<(String, String)> {
    let source = include_str!("../lib.rs");
    let program = &source[source
        .find("#[program")
        .expect("lib.rs has a #[program] module")..];

    let mut endpoints = vec![];
    let mut attributes = String::new();
    for line in program.lines() {
        let line = line.trim();
        if let Some(signature) = line.strip_prefix("pub fn ") {
            let name: String = signature
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            endpoints.push((name, std::mem::take(&mut attributes)));
        } else if line.starts_with("#[") {
            attributes.push_str(line);
        } else if !line.starts_with("///") {
            attributes.clear();
        }
    }
    endpoints
}

// Fails when an endpoint is added to `lib.rs` without deciding how it checks the circuit breaker,
// or when the check of an existing endpoint is removed or moved to another group
#[test]
fn test_every_endpoint_checks_circuit_breaker() {
    let endpoints = program_endpoints();
    assert_eq!(
        endpoints.len(),
        EXPECTED_CHECKS.len(),
        "an endpoint was added to or removed from lib.rs, update EXPECTED_CHECKS"
    );

    for (name, attributes) in endpoints {
        let (_, expected) = EXPECTED_CHECKS
            .iter()
            .find(|(expected_name, _)| *expected_name == name)
            .unwrap_or_else(|| panic!("{name} is missing from EXPECTED_CHECKS"));

        let group_after = |prefix: &str| {
            attributes.split_once(prefix).map(|(_, rest)| {
                rest.chars()
                    .take_while(|c| c.is_alphanumeric())
                    .collect::<String>()
            })
        };
        let group =
            group_after("check_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::");
        let optional_group =
            group_after("check_optional_circuit_breaker(ctx.remaining_accounts, ActionGroup::");
        let optional_account_group = group_after(
            "check_optional_account_circuit_breaker(&ctx.accounts.event_authority, ActionGroup::",
        );

        match (expected, group, optional_group, optional_account_group) {
            (Check::EventCpiAccount(expected_group), Some(group), None, None)
            | (Check::RemainingAccount(expected_group), None, Some(group), None)
            | (Check::OptionalAccount(expected_group), None, None, Some(group)) => {
                assert_eq!(group, *expected_group, "{name}")
            }
            (Check::Never, None, None, None) => {}
            (expected, group, optional_group, optional_account_group) => {
                panic!(
                    "{name}: expected {expected:?}, found {group:?}, optional {optional_group:?}, \
                     optional account {optional_account_group:?}"
                )
            }
        }
    }
}

// These endpoints take the event authority and the program as their first two remaining accounts,
// so a handler of one of them that reads its remaining accounts without stripping them would parse
// them as its own accounts, e.g. as the DAMM v2 config
#[test]
fn test_handlers_strip_event_authority_from_remaining_accounts() {
    let instructions_dir =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/instructions");
    // Handlers of the endpoints that EXPECTED_CHECKS gives a `Check::RemainingAccount`
    let handlers = [
        "migration/dynamic_amm_v2/migrate_damm_v2_initialize_pool.rs",
        "operator/ix_claim_protocol_fee2.rs",
    ];
    assert_eq!(
        handlers.len(),
        EXPECTED_CHECKS
            .iter()
            .filter(|(_, check)| matches!(check, Check::RemainingAccount(_)))
            .count()
    );

    for handler in handlers {
        let file = instructions_dir.join(handler);
        let source: String = std::fs::read_to_string(&file)
            .unwrap()
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        let reads = source.matches("ctx.remaining_accounts").count();
        let stripped_reads = source
            .matches("strip_leading_event_cpi_accounts(ctx.remaining_accounts)")
            .count();
        assert!(reads > 0, "{} reads no remaining accounts", file.display());
        assert_eq!(
            reads,
            stripped_reads,
            "{} reads ctx.remaining_accounts without strip_leading_event_cpi_accounts",
            file.display()
        );
    }
}

// `initialize_circuit_breaker` creates the event authority from this seed, so it must be the seed
// that Anchor derives the event authority from
#[test]
fn test_event_authority_seed_matches_anchor() {
    assert_eq!(
        Pubkey::find_program_address(&[crate::constants::seeds::EVENT_AUTHORITY], &crate::ID),
        crate::EVENT_AUTHORITY_AND_BUMP
    );
}

/// Runs `strip_leading_event_cpi_accounts` on accounts with these keys. Returns whether it
/// returned an event authority and the keys of the accounts left for the handler, or `None` when
/// it failed
fn strip_leading_keys(keys: &[Pubkey]) -> Option<(bool, Vec<Pubkey>)> {
    let owner = Pubkey::default();
    let mut lamports = vec![0u64; keys.len()];
    let mut data = vec![[0u8; 0]; keys.len()];
    let accounts: Vec<AccountInfo> = keys
        .iter()
        .zip(lamports.iter_mut())
        .zip(data.iter_mut())
        .map(|((key, lamports), data)| {
            AccountInfo::new(key, false, false, lamports, data, &owner, false)
        })
        .collect();

    strip_leading_event_cpi_accounts(&accounts)
        .ok()
        .map(|(event_authority, rest)| {
            (
                event_authority.is_some(),
                rest.iter().map(|account| *account.key).collect(),
            )
        })
}

#[test]
fn test_strip_leading_event_cpi_accounts() {
    let event_authority = crate::EVENT_AUTHORITY_AND_BUMP.0;
    let program = crate::ID;
    let own_accounts = [Pubkey::new_unique(), Pubkey::new_unique()];

    // Both accounts first, in order: they are split off and the rest is left for the handler
    assert_eq!(
        strip_leading_keys(&[event_authority, program, own_accounts[0], own_accounts[1]]),
        Some((true, own_accounts.to_vec()))
    );
    assert_eq!(
        strip_leading_keys(&[event_authority, program]),
        Some((true, vec![]))
    );

    // The event authority first, with the program missing or not second: fails
    for keys in [
        vec![event_authority],
        vec![event_authority, own_accounts[0], own_accounts[1]],
        vec![event_authority, own_accounts[0], program],
        vec![event_authority, event_authority, program],
    ] {
        assert_eq!(strip_leading_keys(&keys), None, "{keys:?}");
    }

    // A list that doesn't start with the event authority is left unchanged for the handler, like
    // the list of a client built before the circuit breaker
    for keys in [
        vec![],
        own_accounts.to_vec(),
        vec![program],
        vec![program, event_authority],
        vec![own_accounts[0], event_authority, program],
    ] {
        assert_eq!(strip_leading_keys(&keys), Some((false, keys)));
    }
}
