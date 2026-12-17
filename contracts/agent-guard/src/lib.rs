#![no_std]
//! AgentGuard: a spend-policy vault for AI agents on Soroban.
//!
//! A human owner funds the vault with a token (for example native XLM through its
//! Stellar Asset Contract). Each agent gets its own policy:
//!
//! * `per_tx_max`   largest single payment the agent may make
//! * `daily_limit`  total the agent may spend per fixed UTC day (ledger time), not a sliding 24h
//! * `cosign_above` payments above this need the owner's approval
//! * `payees`       allow-list of addresses the agent may pay
//! * `frozen`       kill switch, only cleared by `set_frozen(agent, false)`
//!
//! Every decision, including denials, is emitted as an event so an auditor can
//! rebuild the full history from the chain. Denials do not revert: the call returns
//! `Outcome::Denied(reason)` so the attempt itself is on the record.
//!
//! `pay_ref` is `pay` plus a 32-byte reference (for example the hash of an x402
//! nonce) that is carried into every event and co-sign request, so a seller can
//! tie one vault payment to one purchase.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, BytesN, Env, Vec,
};

const DAY_SECONDS: u64 = 86_400;
const TTL_THRESHOLD: u32 = 17_280; // about 1 day of ledgers
const TTL_EXTEND: u32 = 518_400; // about 30 days of ledgers
/// A co-sign request must be approved within this many seconds of being made.
const REQUEST_TTL_SECONDS: u64 = DAY_SECONDS;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub per_tx_max: i128,
    pub daily_limit: i128,
    pub cosign_above: i128,
    pub payees: Vec<Address>,
    pub frozen: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DaySpend {
    pub day: u64,
    pub spent: i128,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReqStatus {
    Pending,
    Approved,
    Rejected,
    /// Closed because policy refused it at approval time (frozen, budget spent, expired).
    Closed,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Request {
    pub id: u64,
    pub agent: Address,
    pub to: Address,
    pub amount: i128,
    pub created: u64,
    pub status: ReqStatus,
    /// The reference the agent passed to `pay_ref` (all zeros for `pay`).
    pub memo: BytesN<32>,
}

/// Why a payment was refused. Stable numeric codes for off-chain tooling.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Reason {
    Frozen = 1,
    PayeeNotAllowed = 2,
    OverPerTx = 3,
    OverDaily = 4,
    NoPolicy = 5,
    Expired = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Outcome {
    Paid,
    Pending(u64),
    Denied(Reason),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    NoPolicy = 3,
    BadAmount = 4,
    BadPolicy = 5,
    NoRequest = 6,
    NotPending = 7,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Owner,
    Token,
    NextId,
    Policy(Address),
    Spend(Address),
    Req(u64),
}

// ---- events (one per decision, the audit trail) ----

#[contractevent]
pub struct PolicySet {
    #[topic]
    pub agent: Address,
    pub policy: Policy,
}

#[contractevent]
pub struct Paid {
    #[topic]
    pub agent: Address,
    pub to: Address,
    pub amount: i128,
    pub spent_today: i128,
    pub memo: BytesN<32>,
}

#[contractevent]
pub struct Denied {
    #[topic]
    pub agent: Address,
    pub to: Address,
    pub amount: i128,
    pub reason: Reason,
    pub memo: BytesN<32>,
}

#[contractevent]
pub struct CosignRequested {
    #[topic]
    pub agent: Address,
    pub id: u64,
    pub to: Address,
    pub amount: i128,
    pub memo: BytesN<32>,
}

#[contractevent]
pub struct Approved {
    #[topic]
    pub agent: Address,
    pub id: u64,
    pub to: Address,
    pub amount: i128,
    pub memo: BytesN<32>,
}

/// The owner tried to approve, but policy refused. The request is closed.
#[contractevent]
pub struct ApprovalDenied {
    #[topic]
    pub agent: Address,
    pub id: u64,
    pub reason: Reason,
}

#[contractevent]
pub struct Withdrawn {
    #[topic]
    pub owner: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Rejected {
    #[topic]
    pub agent: Address,
    pub id: u64,
}

#[contractevent]
pub struct FreezeSet {
    #[topic]
    pub agent: Address,
    pub frozen: bool,
}

#[contract]
pub struct AgentGuard;

fn owner(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Owner)
        .unwrap_or_else(|| panic_with_error!(env, Error::NotInitialized))
}

fn token_addr(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Token)
        .unwrap_or_else(|| panic_with_error!(env, Error::NotInitialized))
}

fn token_client(env: &Env) -> token::Client<'_> {
    token::Client::new(env, &token_addr(env))
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

fn get_policy(env: &Env, agent: &Address) -> Policy {
    let key = DataKey::Policy(agent.clone());
    let p = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(env, Error::NoPolicy));
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    p
}

fn try_policy(env: &Env, agent: &Address) -> Option<Policy> {
    let key = DataKey::Policy(agent.clone());
    let p: Option<Policy> = env.storage().persistent().get(&key);
    if p.is_some() {
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }
    p
}

fn today(env: &Env) -> u64 {
    env.ledger().timestamp() / DAY_SECONDS
}

fn spent_today_of(env: &Env, agent: &Address) -> i128 {
    let s: Option<DaySpend> = env
        .storage()
        .persistent()
        .get(&DataKey::Spend(agent.clone()));
    match s {
        Some(s) if s.day == today(env) => s.spent,
        _ => 0,
    }
}

fn record_spend(env: &Env, agent: &Address, total: i128) {
    let key = DataKey::Spend(agent.clone());
    env.storage().persistent().set(
        &key,
        &DaySpend {
            day: today(env),
            spent: total,
        },
    );
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

/// Checks that apply both when an agent asks and when the owner approves later.
fn check(p: &Policy, to: &Address, amount: i128, spent: i128) -> Option<Reason> {
    if p.frozen {
        return Some(Reason::Frozen);
    }
    if !p.payees.contains(to) {
        return Some(Reason::PayeeNotAllowed);
    }
    if amount > p.per_tx_max {
        return Some(Reason::OverPerTx);
    }
    match spent.checked_add(amount) {
        Some(total) if total <= p.daily_limit => None,
        _ => Some(Reason::OverDaily),
    }
}

fn store_req(env: &Env, r: &Request) {
    let key = DataKey::Req(r.id);
    env.storage().persistent().set(&key, r);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn load_pending(env: &Env, id: u64) -> Request {
    let r: Request = env
        .storage()
        .persistent()
        .get(&DataKey::Req(id))
        .unwrap_or_else(|| panic_with_error!(env, Error::NoRequest));
    if r.status != ReqStatus::Pending {
        panic_with_error!(env, Error::NotPending);
    }
    r
}

#[contractimpl]
impl AgentGuard {
    /// Set the human owner and the token the vault pays out in.
    pub fn __constructor(env: Env, owner: Address, token: Address) {
        if env.storage().instance().has(&DataKey::Owner) {
            panic_with_error!(&env, Error::AlreadyInitialized);
        }
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::NextId, &1u64);
    }

    /// Owner: create or replace an agent's policy.
    ///
    /// A policy edit never lifts a freeze: if the agent is frozen it stays frozen
    /// until the owner calls `set_frozen(agent, false)` on purpose.
    pub fn set_policy(env: Env, agent: Address, policy: Policy) {
        owner(&env).require_auth();
        if policy.per_tx_max <= 0
            || policy.daily_limit <= 0
            || policy.cosign_above < 0
            || policy.per_tx_max > policy.daily_limit
        {
            panic_with_error!(&env, Error::BadPolicy);
        }
        let key = DataKey::Policy(agent.clone());
        let mut policy = policy;
        let was_frozen = env
            .storage()
            .persistent()
            .get::<_, Policy>(&key)
            .map(|p| p.frozen)
            .unwrap_or(false);
        policy.frozen = policy.frozen || was_frozen;
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        bump_instance(&env);
        PolicySet { agent, policy }.publish(&env);
    }

    /// Owner: kill switch. A frozen agent cannot pay and its pending requests cannot be approved.
    pub fn set_frozen(env: Env, agent: Address, frozen: bool) {
        owner(&env).require_auth();
        bump_instance(&env);
        let mut p = get_policy(&env, &agent);
        p.frozen = frozen;
        env.storage()
            .persistent()
            .set(&DataKey::Policy(agent.clone()), &p);
        FreezeSet { agent, frozen }.publish(&env);
    }

    /// Agent: pay `amount` to `to` under its policy.
    pub fn pay(env: Env, agent: Address, to: Address, amount: i128) -> Outcome {
        let memo = BytesN::from_array(&env, &[0u8; 32]);
        Self::pay_ref(env, agent, to, amount, memo)
    }

    /// Agent: like `pay`, with a 32-byte reference that is recorded in the
    /// `paid`, `denied`, `cosign_requested` and `approved` events.
    pub fn pay_ref(
        env: Env,
        agent: Address,
        to: Address,
        amount: i128,
        memo: BytesN<32>,
    ) -> Outcome {
        agent.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        bump_instance(&env);
        let Some(p) = try_policy(&env, &agent) else {
            Denied {
                agent,
                to,
                amount,
                reason: Reason::NoPolicy,
                memo,
            }
            .publish(&env);
            return Outcome::Denied(Reason::NoPolicy);
        };
        let spent = spent_today_of(&env, &agent);
        if let Some(reason) = check(&p, &to, amount, spent) {
            Denied {
                agent,
                to,
                amount,
                reason,
                memo,
            }
            .publish(&env);
            return Outcome::Denied(reason);
        }
        if amount > p.cosign_above {
            let id: u64 = env
                .storage()
                .instance()
                .get(&DataKey::NextId)
                .unwrap_or_else(|| panic_with_error!(&env, Error::NotInitialized));
            env.storage().instance().set(&DataKey::NextId, &(id + 1));
            store_req(
                &env,
                &Request {
                    id,
                    agent: agent.clone(),
                    to: to.clone(),
                    amount,
                    created: env.ledger().timestamp(),
                    status: ReqStatus::Pending,
                    memo: memo.clone(),
                },
            );
            CosignRequested {
                agent,
                id,
                to,
                amount,
                memo,
            }
            .publish(&env);
            return Outcome::Pending(id);
        }
        token_client(&env).transfer(&env.current_contract_address(), &to, &amount);
        let total = spent + amount; // cannot overflow: check() proved total <= daily_limit
        record_spend(&env, &agent, total);
        Paid {
            agent,
            to,
            amount,
            spent_today: total,
            memo,
        }
        .publish(&env);
        Outcome::Paid
    }

    /// Owner: co-sign a pending request. Policy is checked again at approval time,
    /// so a freeze, a spent daily budget or an old request still wins. A request
    /// refused here is closed for good; the agent has to ask again.
    pub fn approve(env: Env, id: u64) -> Outcome {
        owner(&env).require_auth();
        bump_instance(&env);
        let mut r = load_pending(&env, id);
        let p = get_policy(&env, &r.agent);
        let spent = spent_today_of(&env, &r.agent);
        let expired = env.ledger().timestamp() > r.created + REQUEST_TTL_SECONDS;
        let refusal = if expired {
            Some(Reason::Expired)
        } else {
            check(&p, &r.to, r.amount, spent)
        };
        if let Some(reason) = refusal {
            r.status = ReqStatus::Closed;
            store_req(&env, &r);
            ApprovalDenied {
                agent: r.agent,
                id,
                reason,
            }
            .publish(&env);
            return Outcome::Denied(reason);
        }
        token_client(&env).transfer(&env.current_contract_address(), &r.to, &r.amount);
        record_spend(&env, &r.agent, spent + r.amount);
        r.status = ReqStatus::Approved;
        store_req(&env, &r);
        Approved {
            agent: r.agent,
            id,
            to: r.to,
            amount: r.amount,
            memo: r.memo,
        }
        .publish(&env);
        Outcome::Paid
    }

    /// Owner: refuse a pending request.
    pub fn reject(env: Env, id: u64) {
        owner(&env).require_auth();
        bump_instance(&env);
        let mut r = load_pending(&env, id);
        r.status = ReqStatus::Rejected;
        store_req(&env, &r);
        Rejected { agent: r.agent, id }.publish(&env);
    }

    /// Owner: take funds back out of the vault.
    pub fn withdraw(env: Env, amount: i128) {
        let o = owner(&env);
        o.require_auth();
        bump_instance(&env);
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        token_client(&env).transfer(&env.current_contract_address(), &o, &amount);
        Withdrawn { owner: o, amount }.publish(&env);
    }

    // ---- read-only views ----

    pub fn owner(env: Env) -> Address {
        owner(&env)
    }

    pub fn token(env: Env) -> Address {
        token_addr(&env)
    }

    pub fn policy(env: Env, agent: Address) -> Policy {
        get_policy(&env, &agent)
    }

    pub fn spent_today(env: Env, agent: Address) -> i128 {
        spent_today_of(&env, &agent)
    }

    pub fn request(env: Env, id: u64) -> Request {
        env.storage()
            .persistent()
            .get(&DataKey::Req(id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::NoRequest))
    }
}

mod test;
