-- Owner decision 2026-12-12 (real estate = advertising fee). New paying "side" AD_FEE for the brokerage_fees row that
-- carries the ad fee and its QR store / interpreter / platform shares. Own migration: a new enum value cannot be used in
-- the transaction that adds it (the next migration uses it).
ALTER TYPE "FeeSide" ADD VALUE IF NOT EXISTS 'AD_FEE';
