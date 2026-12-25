-- A role for warehouse staff who pack parcels (build plan follow-up).
-- Additive: one new enum value. Nothing existing changes.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'packer';
