CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  wallet        TEXT UNIQUE NOT NULL,            -- lowercase 0x address
  deposit_tag   TEXT UNIQUE NOT NULL,            -- bytes32 hex used as `account` in Deposited
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- balances in micro-USD of list price. Token bucket tracks credits bought with the project token
-- and the token units behind them, so used token credits can be burned.
CREATE TABLE IF NOT EXISTS balances (
  user_id        BIGINT PRIMARY KEY REFERENCES users(id),
  stable_micro   BIGINT NOT NULL DEFAULT 0 CHECK (stable_micro >= 0),
  token_micro    BIGINT NOT NULL DEFAULT 0 CHECK (token_micro >= 0),
  token_units    NUMERIC(78,0) NOT NULL DEFAULT 0 CHECK (token_units >= 0)
);

CREATE TABLE IF NOT EXISTS ledger (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  kind          TEXT NOT NULL,                   -- deposit | charge | refund | free | adjust
  ref           TEXT NOT NULL,                   -- idempotency key
  delta_micro   BIGINT NOT NULL,
  burn_units    NUMERIC(78,0) NOT NULL DEFAULT 0,  -- token units released for burning by this entry
  meta          JSONB NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, ref)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash    TEXT PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  expires_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS nonces (
  nonce         TEXT PRIMARY KEY,
  expires_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id               BIGSERIAL PRIMARY KEY,
  user_id          BIGINT NOT NULL REFERENCES users(id),
  key_hash         TEXT UNIQUE NOT NULL,
  prefix           TEXT NOT NULL,                -- first chars, shown in UI
  label            TEXT NOT NULL DEFAULT '',
  daily_cap_micro  BIGINT,                       -- null = no cap
  revoked_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id             TEXT PRIMARY KEY,               -- 0x + 32 bytes
  user_id        BIGINT NOT NULL REFERENCES users(id),
  api_key_id     BIGINT REFERENCES api_keys(id),
  model          TEXT NOT NULL,
  input          JSONB NOT NULL,
  status         TEXT NOT NULL,                  -- queued | running | done | failed
  cost_micro     BIGINT NOT NULL,
  paid_with      TEXT NOT NULL,                  -- credits | free
  token_micro    BIGINT NOT NULL DEFAULT 0,      -- part of cost taken from the token bucket
  burn_units     NUMERIC(78,0) NOT NULL DEFAULT 0, -- token units behind that part
  provider       TEXT NOT NULL,
  provider_ref   TEXT,
  output         JSONB,
  error          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS jobs_open ON jobs (status) WHERE status IN ('queued','running');
CREATE INDEX IF NOT EXISTS jobs_finished ON jobs (finished_at) WHERE status = 'done';

CREATE TABLE IF NOT EXISTS deposits (
  tx_hash       TEXT NOT NULL,
  log_index     INT NOT NULL,
  block_number  BIGINT NOT NULL,
  payer         TEXT NOT NULL,
  asset         TEXT NOT NULL,
  amount        NUMERIC(78,0) NOT NULL,
  account       TEXT NOT NULL,
  user_id       BIGINT REFERENCES users(id),
  usd_micro     BIGINT NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);

CREATE TABLE IF NOT EXISTS receipts (
  hour          BIGINT PRIMARY KEY,
  root          TEXT NOT NULL,
  count         INT NOT NULL,
  tree          JSONB NOT NULL,
  tx_hash       TEXT
);

CREATE TABLE IF NOT EXISTS burns (
  batch_id      TEXT PRIMARY KEY,
  units         NUMERIC(78,0) NOT NULL,
  ledger_upto   BIGINT NOT NULL,                 -- ledger ids <= this are covered
  tx_hash       TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kv (
  k  TEXT PRIMARY KEY,
  v  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS free_usage (
  scope         TEXT NOT NULL,                   -- 'user:<id>' or 'global'
  day           INT NOT NULL,                    -- unix day
  micro         BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, day)
);

-- project-token balances, rebuilt from Transfer events
CREATE TABLE IF NOT EXISTS token_balances (
  wallet        TEXT PRIMARY KEY,
  balance       NUMERIC(78,0) NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS token_balance_history (
  wallet        TEXT NOT NULL,
  ts            TIMESTAMPTZ NOT NULL,
  balance       NUMERIC(78,0) NOT NULL          -- balance right after this change
);
CREATE INDEX IF NOT EXISTS tbh_wallet_ts ON token_balance_history (wallet, ts);

-- sampled token price (USD per whole token, 18 decimals)
CREATE TABLE IF NOT EXISTS token_prices (
  ts            TIMESTAMPTZ PRIMARY KEY,
  usd_1e18      NUMERIC(78,0) NOT NULL,
  hype_usd      TEXT NOT NULL,
  token_in_hype TEXT NOT NULL
);

-- ---------------------------------------------------------------- v2: staking, stake credit, Earn
ALTER TABLE token_balances ADD COLUMN IF NOT EXISTS staked NUMERIC(78,0) NOT NULL DEFAULT 0;
-- one row per wallet per block time (last value wins), so a stake (transfer out + stake in, same
-- transaction) never shows as a dip in the lowest-balance window
CREATE UNIQUE INDEX IF NOT EXISTS tbh_wallet_ts_u ON token_balance_history (wallet, ts);

ALTER TABLE balances ADD COLUMN IF NOT EXISTS yield_micro BIGINT NOT NULL DEFAULT 0 CHECK (yield_micro >= 0);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS yield_micro BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS yield_days (
  day           INT PRIMARY KEY,                 -- unix day the grant is for
  budget_micro  BIGINT NOT NULL,
  revenue_micro BIGINT NOT NULL,                 -- paid revenue of the day before
  stakers       INT NOT NULL,
  total_staked  NUMERIC(78,0) NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS earn_epochs (
  epoch         BIGINT PRIMARY KEY,
  root          TEXT NOT NULL,
  allocated     NUMERIC(78,0) NOT NULL,
  added         NUMERIC(78,0) NOT NULL,          -- new HYPE shared out in this epoch
  holders       INT NOT NULL,
  tree          JSONB NOT NULL,                  -- StandardMerkleTree dump: every wallet's cumulative HYPE, and proofs
  tx            TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- v3: GPU rental
CREATE TABLE IF NOT EXISTS pods (
  id             TEXT PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id),
  gpu            TEXT NOT NULL,                  -- our catalogue id
  class          TEXT NOT NULL,
  provider_ref   TEXT,
  status         TEXT NOT NULL,                  -- starting | running | stopping | terminated | failed
  price_micro_hr BIGINT NOT NULL,                -- what we charge, fixed at start
  cost_micro_hr  BIGINT NOT NULL DEFAULT 0,      -- what the provider charges us
  billed_until   TIMESTAMPTZ NOT NULL,
  billed_micro   BIGINT NOT NULL DEFAULT 0,
  access         JSONB,
  end_reason     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS pods_open ON pods (status) WHERE status IN ('starting','running','stopping');
CREATE INDEX IF NOT EXISTS pods_user ON pods (user_id, created_at);

-- ---------------------------------------------------------------- v4: burns claim their ledger rows
-- A watermark on ledger ids could skip rows committed late; each settle row now records its batch.
-- A batch is 'pending' from before its tx is sent until the tx is confirmed, so a crash never
-- leads to a second burn of the same units.
ALTER TABLE ledger ADD COLUMN IF NOT EXISTS burn_batch TEXT;
ALTER TABLE burns ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT 'done';
ALTER TABLE burns ADD COLUMN IF NOT EXISTS from_block BIGINT;
CREATE INDEX IF NOT EXISTS ledger_unburned ON ledger (id) WHERE kind = 'settle' AND burn_batch IS NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM kv WHERE k = 'burns_v4') THEN
    UPDATE ledger SET burn_batch = 'legacy'
     WHERE kind = 'settle' AND burn_batch IS NULL AND id <= (SELECT COALESCE(MAX(ledger_upto), 0) FROM burns);
    INSERT INTO kv (k, v) VALUES ('burns_v4', '1');
  END IF;
END $$;

-- v4: the jobs loop polls the least recently checked open jobs first
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS polled_at TIMESTAMPTZ;

-- v4: per-user job lookups (history, concurrency, input-failure throttle)
CREATE INDEX IF NOT EXISTS jobs_user ON jobs (user_id, created_at DESC);

-- v5: x402 payments, settled by our relayer. One row per (network, owner, nonce): the permit nonce on
-- Elysium, the EIP-3009 authorization nonce (bytes32 as a number) on HyperEVM.
CREATE TABLE IF NOT EXISTS x402_payments (
  id           BIGSERIAL PRIMARY KEY,
  network      TEXT NOT NULL DEFAULT 'eip155:99901',
  owner        TEXT NOT NULL,
  nonce        NUMERIC(78,0) NOT NULL,
  value_units  NUMERIC(78,0) NOT NULL,
  model        TEXT NOT NULL,
  status       TEXT NOT NULL,                  -- settling | paid | failed
  tx_hash      TEXT,
  job_id       TEXT,
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS x402_job ON x402_payments (job_id);
-- v6: payments on several networks (tables made by v5 had UNIQUE (owner, nonce) and no network)
ALTER TABLE x402_payments ADD COLUMN IF NOT EXISTS network TEXT NOT NULL DEFAULT 'eip155:99901';
CREATE UNIQUE INDEX IF NOT EXISTS x402_pay_once ON x402_payments (network, owner, nonce);
ALTER TABLE x402_payments DROP CONSTRAINT IF EXISTS x402_payments_owner_nonce_key;
CREATE INDEX IF NOT EXISTS x402_settling ON x402_payments (created_at) WHERE status = 'settling';
CREATE INDEX IF NOT EXISTS x402_owner_failed ON x402_payments (owner, created_at) WHERE status = 'failed';

-- ---------------------------------------------------------------- v7: bonus credit, gallery, weekly contest
-- Bonus credit (contest prizes) is spent after stake credit; it is never paid revenue and never burned.
ALTER TABLE balances ADD COLUMN IF NOT EXISTS promo_micro BIGINT NOT NULL DEFAULT 0 CHECK (promo_micro >= 0);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS promo_micro BIGINT NOT NULL DEFAULT 0;

-- Outputs their owners chose to show in public. A published output's file outlives the retention window.
CREATE TABLE IF NOT EXISTS gallery (
  job_id        TEXT PRIMARY KEY REFERENCES jobs(id),
  user_id       BIGINT NOT NULL REFERENCES users(id),
  model         TEXT NOT NULL,
  kind          TEXT NOT NULL,                   -- image | video
  file          TEXT NOT NULL,                   -- file name in the job folder
  prompt        TEXT,                            -- null when the owner keeps it private
  week          INT NOT NULL,                    -- contest week it entered (weeks start Monday 00:00 UTC)
  likes         INT NOT NULL DEFAULT 0 CHECK (likes >= 0),
  votes         INT NOT NULL DEFAULT 0 CHECK (votes >= 0), -- likes from holder wallets: the contest score
  reports       INT NOT NULL DEFAULT 0 CHECK (reports >= 0),
  hidden        BOOLEAN NOT NULL DEFAULT false,  -- by a moderator, or by enough reports until reviewed
  reviewed      BOOLEAN NOT NULL DEFAULT false,  -- a moderator decided (or the owner withdrew it): reports no longer hide it
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- reports a moderator has seen; more than this puts the entry back in the review queue
ALTER TABLE gallery ADD COLUMN IF NOT EXISTS reviewed_reports INT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS gallery_week ON gallery (week, votes DESC, created_at) WHERE NOT hidden;
CREATE INDEX IF NOT EXISTS gallery_new ON gallery (created_at DESC) WHERE NOT hidden;
CREATE INDEX IF NOT EXISTS gallery_user ON gallery (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS gallery_likes (
  job_id        TEXT NOT NULL REFERENCES gallery(job_id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  counts        BOOLEAN NOT NULL,                -- the voter held at least the Holder tier when voting
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, user_id)
);

CREATE TABLE IF NOT EXISTS gallery_reports (
  job_id        TEXT NOT NULL REFERENCES gallery(job_id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  reason        TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, user_id)
);

-- One row per settled week: the winners as they stood at the close (later changes do not rewrite it).
CREATE TABLE IF NOT EXISTS contest_weeks (
  week          INT PRIMARY KEY,
  winners       JSONB NOT NULL,
  settled_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- v8: characters (LoRA training)
-- A character is a LoRA trained on a few of the owner's pictures. Its training is a job; the job's
-- folder holds lora.safetensors and preview.jpg. The pictures stay under FILES_DIR/datasets/<id>
-- only until training succeeds or the character is deleted.
CREATE TABLE IF NOT EXISTS characters (
  id            TEXT PRIMARY KEY,                -- ch_ + 24 hex
  user_id       BIGINT NOT NULL REFERENCES users(id),
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('subject', 'style')),
  trigger       TEXT NOT NULL,                   -- the rare word that calls it up in a prompt
  class_word    TEXT,                            -- what a subject is ("woman", "copper robot"); NULL for a style
  images        INT NOT NULL DEFAULT 0 CHECK (images >= 0),
  job_id        TEXT REFERENCES jobs(id),        -- the latest training job
  train_claim   TIMESTAMPTZ,                     -- set while a training job is being started
  deleted_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS characters_user ON characters (user_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS characters_job ON characters (job_id);
