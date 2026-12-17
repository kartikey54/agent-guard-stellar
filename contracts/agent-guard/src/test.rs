#![cfg(test)]

use super::*;
use soroban_sdk::testutils::{Address as _, Events as _, Ledger};
use soroban_sdk::{token::StellarAssetClient, vec, Env, Event};

struct Setup<'a> {
    env: Env,
    guard: AgentGuardClient<'a>,
    token: token::Client<'a>,
    owner: Address,
    agent: Address,
    shop: Address,
    stranger: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let shop = Address::generate(&env);
    let stranger = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(owner.clone());
    let token_addr = sac.address();
    let guard_id = env.register(AgentGuard, (owner.clone(), token_addr.clone()));
    StellarAssetClient::new(&env, &token_addr).mint(&guard_id, &10_000);

    let guard = AgentGuardClient::new(&env, &guard_id);
    guard.set_policy(
        &agent,
        &Policy {
            per_tx_max: 500,
            daily_limit: 1_000,
            cosign_above: 200,
            payees: vec![&env, shop.clone()],
            frozen: false,
        },
    );
    let token = token::Client::new(&env, &token_addr);
    Setup {
        env,
        guard,
        token,
        owner,
        agent,
        shop,
        stranger,
    }
}

#[test]
fn small_payment_to_allowed_payee_is_paid() {
    let s = setup();
    assert_eq!(s.guard.pay(&s.agent, &s.shop, &150), Outcome::Paid);
    assert_eq!(s.token.balance(&s.shop), 150);
    assert_eq!(s.guard.spent_today(&s.agent), 150);
}

#[test]
fn pay_requires_agent_signature() {
    let s = setup();
    s.guard.pay(&s.agent, &s.shop, &10);
    let auths = s.env.auths();
    assert_eq!(auths[0].0, s.agent);
}

#[test]
fn unknown_payee_is_denied_and_nothing_moves() {
    let s = setup();
    assert_eq!(
        s.guard.pay(&s.agent, &s.stranger, &50),
        Outcome::Denied(Reason::PayeeNotAllowed)
    );
    assert_eq!(s.token.balance(&s.stranger), 0);
    assert_eq!(s.guard.spent_today(&s.agent), 0);
}

#[test]
fn over_per_tx_cap_is_denied() {
    let s = setup();
    assert_eq!(
        s.guard.pay(&s.agent, &s.shop, &501),
        Outcome::Denied(Reason::OverPerTx)
    );
}

#[test]
fn daily_limit_holds_and_resets_next_day() {
    let s = setup();
    for _ in 0..5 {
        assert_eq!(s.guard.pay(&s.agent, &s.shop, &200), Outcome::Paid);
    }
    assert_eq!(
        s.guard.pay(&s.agent, &s.shop, &1),
        Outcome::Denied(Reason::OverDaily)
    );
    s.env.ledger().with_mut(|l| l.timestamp += DAY_SECONDS);
    assert_eq!(s.guard.spent_today(&s.agent), 0);
    assert_eq!(s.guard.pay(&s.agent, &s.shop, &200), Outcome::Paid);
}

#[test]
fn large_payment_waits_for_owner_then_pays() {
    let s = setup();
    assert_eq!(s.guard.pay(&s.agent, &s.shop, &400), Outcome::Pending(1));
    assert_eq!(s.token.balance(&s.shop), 0);
    assert_eq!(s.guard.request(&1).status, ReqStatus::Pending);

    assert_eq!(s.guard.approve(&1), Outcome::Paid);
    assert_eq!(s.env.auths()[0].0, s.owner); // approval needs the owner's signature
    assert_eq!(s.token.balance(&s.shop), 400);
    assert_eq!(s.guard.request(&1).status, ReqStatus::Approved);
    assert_eq!(s.guard.spent_today(&s.agent), 400);
}

#[test]
fn rejected_request_cannot_be_approved() {
    let s = setup();
    s.guard.pay(&s.agent, &s.shop, &400);
    s.guard.reject(&1);
    assert_eq!(s.guard.request(&1).status, ReqStatus::Rejected);
    assert_eq!(s.guard.try_approve(&1), Err(Ok(Error::NotPending.into())));
}

#[test]
fn freeze_blocks_payments_and_pending_approvals() {
    let s = setup();
    s.guard.pay(&s.agent, &s.shop, &400);
    s.guard.set_frozen(&s.agent, &true);
    assert_eq!(
        s.guard.pay(&s.agent, &s.shop, &10),
        Outcome::Denied(Reason::Frozen)
    );
    assert_eq!(s.guard.approve(&1), Outcome::Denied(Reason::Frozen));
    assert_eq!(s.token.balance(&s.shop), 0);
    // refused at approval = closed for good, even after unfreezing
    assert_eq!(s.guard.request(&1).status, ReqStatus::Closed);
    s.guard.set_frozen(&s.agent, &false);
    assert_eq!(s.guard.try_approve(&1), Err(Ok(Error::NotPending.into())));
}

#[test]
fn policy_edit_does_not_lift_a_freeze() {
    let s = setup();
    s.guard.set_frozen(&s.agent, &true);
    // owner raises the limits while the agent is frozen, with frozen: false in the new policy
    s.guard.set_policy(
        &s.agent,
        &Policy {
            per_tx_max: 900,
            daily_limit: 2_000,
            cosign_above: 800,
            payees: vec![&s.env, s.shop.clone()],
            frozen: false,
        },
    );
    assert!(s.guard.policy(&s.agent).frozen);
    assert_eq!(
        s.guard.pay(&s.agent, &s.shop, &10),
        Outcome::Denied(Reason::Frozen)
    );
    // only an explicit unfreeze lifts it, and the new limits then apply
    s.guard.set_frozen(&s.agent, &false);
    assert_eq!(s.guard.pay(&s.agent, &s.shop, &700), Outcome::Paid);
}

#[test]
fn approval_rechecks_daily_budget() {
    let s = setup();
    s.guard.pay(&s.agent, &s.shop, &400); // pending #1
    s.guard.pay(&s.agent, &s.shop, &400); // pending #2
    s.guard.pay(&s.agent, &s.shop, &400); // pending #3
    assert_eq!(s.guard.approve(&1), Outcome::Paid);
    assert_eq!(s.guard.approve(&2), Outcome::Paid);
    assert_eq!(s.guard.approve(&3), Outcome::Denied(Reason::OverDaily));
    assert_eq!(s.token.balance(&s.shop), 800);
}

#[test]
fn agent_without_policy_is_denied_on_the_record() {
    let s = setup();
    let rogue = Address::generate(&s.env);
    assert_eq!(
        s.guard.pay(&rogue, &s.shop, &1),
        Outcome::Denied(Reason::NoPolicy)
    );
    assert_eq!(
        s.env
            .events()
            .all()
            .filter_by_contract(&s.guard.address)
            .events()
            .len(),
        1
    );
}

#[test]
fn old_request_expires_before_approval() {
    let s = setup();
    s.guard.pay(&s.agent, &s.shop, &400);
    s.env
        .ledger()
        .with_mut(|l| l.timestamp += REQUEST_TTL_SECONDS + 1);
    assert_eq!(s.guard.approve(&1), Outcome::Denied(Reason::Expired));
    assert_eq!(s.token.balance(&s.shop), 0);
}

#[test]
fn owner_functions_need_the_owner_signature() {
    let s = setup();
    let owner_signed = |s: &Setup| s.env.auths().iter().any(|a| a.0 == s.owner);
    let p = s.guard.policy(&s.agent);
    s.guard.set_policy(&s.agent, &p);
    assert!(owner_signed(&s));
    s.guard.set_frozen(&s.agent, &false);
    assert!(owner_signed(&s));
    s.guard.withdraw(&1);
    assert!(owner_signed(&s));
    s.guard.pay(&s.agent, &s.shop, &400);
    s.guard.reject(&1);
    assert!(owner_signed(&s));
}

#[test]
#[should_panic]
fn set_policy_without_owner_signature_fails() {
    let env = Env::default();
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(owner.clone());
    let id = env.register(AgentGuard, (owner, sac.address()));
    let guard = AgentGuardClient::new(&env, &id);
    // no mock_all_auths: the owner never signed
    guard.set_policy(
        &agent,
        &Policy {
            per_tx_max: 1,
            daily_limit: 1,
            cosign_above: 0,
            payees: vec![&env],
            frozen: false,
        },
    );
}

#[test]
#[should_panic]
fn pay_without_agent_signature_fails() {
    let s = setup();
    s.env.set_auths(&[]);
    s.guard.pay(&s.agent, &s.shop, &10);
}

#[test]
fn huge_amounts_do_not_overflow() {
    let s = setup();
    let p = Policy {
        per_tx_max: i128::MAX,
        daily_limit: i128::MAX,
        cosign_above: i128::MAX,
        payees: vec![&s.env, s.shop.clone()],
        frozen: false,
    };
    s.guard.set_policy(&s.agent, &p);
    s.guard.pay(&s.agent, &s.shop, &10);
    assert_eq!(
        s.guard.pay(&s.agent, &s.shop, &i128::MAX),
        Outcome::Denied(Reason::OverDaily)
    );
}

#[test]
fn bad_inputs_are_rejected() {
    let s = setup();
    assert_eq!(
        s.guard.try_pay(&s.agent, &s.shop, &0),
        Err(Ok(Error::BadAmount.into()))
    );
    let bad = Policy {
        per_tx_max: 2_000,
        daily_limit: 1_000,
        cosign_above: 0,
        payees: vec![&s.env],
        frozen: false,
    };
    assert_eq!(
        s.guard.try_set_policy(&s.agent, &bad),
        Err(Ok(Error::BadPolicy.into()))
    );
}

#[test]
fn owner_can_withdraw() {
    let s = setup();
    s.guard.withdraw(&1_000);
    assert_eq!(s.token.balance(&s.owner), 1_000);
}

#[test]
fn every_decision_emits_exactly_one_event() {
    let s = setup();
    let ours = |s: &Setup| {
        s.env
            .events()
            .all()
            .filter_by_contract(&s.guard.address)
            .events()
            .len()
    };

    s.guard.pay(&s.agent, &s.shop, &100); // paid
    assert_eq!(ours(&s), 1);
    s.guard.pay(&s.agent, &s.stranger, &100); // denied, still on the record
    assert_eq!(ours(&s), 1);
    s.guard.pay(&s.agent, &s.shop, &300); // co-sign requested
    assert_eq!(ours(&s), 1);
    s.guard.approve(&1);
    assert_eq!(ours(&s), 1);
}

#[test]
fn pay_ref_carries_the_reference_through_cosign_and_approval() {
    let s = setup();
    let memo = BytesN::from_array(&s.env, &[7u8; 32]);
    assert_eq!(
        s.guard.pay_ref(&s.agent, &s.shop, &300, &memo),
        Outcome::Pending(1)
    );
    assert_eq!(s.guard.request(&1).memo, memo);
    assert_eq!(s.guard.approve(&1), Outcome::Paid);
    let ev = s.env.events().all().filter_by_contract(&s.guard.address);
    assert_eq!(
        ev,
        [Approved {
            agent: s.agent.clone(),
            id: 1,
            to: s.shop.clone(),
            amount: 300,
            memo: memo.clone(),
        }
        .to_xdr(&s.env, &s.guard.address)]
    );
}

#[test]
fn pay_ref_denial_keeps_the_reference_on_the_record() {
    let s = setup();
    let memo = BytesN::from_array(&s.env, &[9u8; 32]);
    assert_eq!(
        s.guard.pay_ref(&s.agent, &s.stranger, &100, &memo),
        Outcome::Denied(Reason::PayeeNotAllowed)
    );
    let ev = s.env.events().all().filter_by_contract(&s.guard.address);
    assert_eq!(
        ev,
        [Denied {
            agent: s.agent.clone(),
            to: s.stranger.clone(),
            amount: 100,
            reason: Reason::PayeeNotAllowed,
            memo,
        }
        .to_xdr(&s.env, &s.guard.address)]
    );
}

#[test]
fn plain_pay_records_a_zero_reference() {
    let s = setup();
    assert_eq!(s.guard.pay(&s.agent, &s.shop, &300), Outcome::Pending(1));
    assert_eq!(
        s.guard.request(&1).memo,
        BytesN::from_array(&s.env, &[0u8; 32])
    );
}
