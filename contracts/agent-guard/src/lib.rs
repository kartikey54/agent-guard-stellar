#![no_std]
//! AgentGuard: a spend-policy vault for AI agents on Soroban.
//!
//! A human owner funds the vault with a token (for example native XLM through its
//! Stellar Asset Contract). Each agent gets its own policy:
//!
//! * `per_tx_max`   largest single payment the agent may make
//! * `daily_limit`  rolling cap per UTC day (ledger time)
//! * `cosign_above` payments above this need the owner's approval
//! * `payees`       allow-list of addresses the agent may pay
//!
//! Every decision, including denials, is emitted as an event so an auditor can
//! rebuild the full history from the chain. Denials do not revert: the call returns
//! `Outcome::Denied(reason)` so the attempt itself is on the record.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, Env, Vec,
};

const DAY_SECONDS: u64 = 86_400;
const TTL_THRESHOLD: u32 = 17_280; // about 1 day of ledgers
const TTL_EXTEND: u32 = 518_400; // about 30 days of ledgers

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
}

#[contractevent]
pub struct Denied {
    #[topic]
    pub agent: Address,
    pub to: Address,
    pub amount: i128,
    pub reason: Reason,
}

#[contractevent]
pub struct CosignRequested {
    #[topic]
    pub agent: Address,
    pub id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Approved {
    #[topic]
    pub agent: Address,
    pub id: u64,
    pub to: Address,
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

fn token_client(env: &Env) -> token::Client<'_> {
    let addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
    token::Client::new(env, &addr)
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
    if spent + amount > p.daily_limit {
        return Some(Reason::OverDaily);
    }
    None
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
        let mut p = get_policy(&env, &agent);
        p.frozen = frozen;
        env.storage()
            .persistent()
            .set(&DataKey::Policy(agent.clone()), &p);
        FreezeSet { agent, frozen }.publish(&env);
    }

    /// Agent: pay `amount` to `to` under its policy.
    pub fn pay(env: Env, agent: Address, to: Address, amount: i128) -> Outcome {
        agent.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        bump_instance(&env);
        let p = get_policy(&env, &agent);
        let spent = spent_today_of(&env, &agent);
        if let Some(reason) = check(&p, &to, amount, spent) {
            Denied {
                agent,
                to,
                amount,
                reason,
            }
            .publish(&env);
            return Outcome::Denied(reason);
        }
        if amount > p.cosign_above {
            let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap();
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
                },
            );
            CosignRequested {
                agent,
                id,
                to,
                amount,
            }
            .publish(&env);
            return Outcome::Pending(id);
        }
        token_client(&env).transfer(&env.current_contract_address(), &to, &amount);
        record_spend(&env, &agent, spent + amount);
        Paid {
            agent,
            to,
            amount,
            spent_today: spent + amount,
        }
        .publish(&env);
        Outcome::Paid
    }

    /// Owner: co-sign a pending request. Policy is checked again at approval time,
    /// so a freeze or a spent daily budget still wins.
    pub fn approve(env: Env, id: u64) -> Outcome {
        owner(&env).require_auth();
        let mut r = load_pending(&env, id);
        let p = get_policy(&env, &r.agent);
        let spent = spent_today_of(&env, &r.agent);
        if let Some(reason) = check(&p, &r.to, r.amount, spent) {
            Denied {
                agent: r.agent.clone(),
                to: r.to.clone(),
                amount: r.amount,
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
        }
        .publish(&env);
        Outcome::Paid
    }

    /// Owner: refuse a pending request.
    pub fn reject(env: Env, id: u64) {
        owner(&env).require_auth();
        let mut r = load_pending(&env, id);
        r.status = ReqStatus::Rejected;
        store_req(&env, &r);
        Rejected { agent: r.agent, id }.publish(&env);
    }

    /// Owner: take funds back out of the vault.
    pub fn withdraw(env: Env, amount: i128) {
        let o = owner(&env);
        o.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        token_client(&env).transfer(&env.current_contract_address(), &o, &amount);
    }

    // ---- read-only views ----

    pub fn owner(env: Env) -> Address {
        owner(&env)
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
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
