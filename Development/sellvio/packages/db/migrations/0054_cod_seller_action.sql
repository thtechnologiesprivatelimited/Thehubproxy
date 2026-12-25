-- What the seller actually did about a flagged COD order.
-- isApproved was a yes/no that cancelled the order locally; the real decision
-- has more than two outcomes and Sellvio should record it, not enact it.
ALTER TABLE cod_fraud_checks
  ADD COLUMN IF NOT EXISTS seller_action text,
  ADD COLUMN IF NOT EXISTS seller_note   text;
