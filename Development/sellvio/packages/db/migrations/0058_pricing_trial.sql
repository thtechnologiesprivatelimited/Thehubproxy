-- Free-forever is replaced by a time-boxed trial.
--
-- The old free tier gave away 200 orders a month — four times what Zoho
-- Inventory's free plan allows (50) — which is squarely inside the band we
-- intend to charge for. A seller doing 100+ orders a month is running a real
-- business, and every one of them was being served for nothing.
--
-- `scale` is the new top tier. `professional` stops meaning "unlimited": every
-- plan now carries a real number, because an unlimited flat fee means the
-- heaviest sellers cost the most to serve and pay the least.
ALTER TYPE plan ADD VALUE IF NOT EXISTS 'trial';
ALTER TYPE plan ADD VALUE IF NOT EXISTS 'scale';
