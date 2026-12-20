-- Migration: 0590_hotel_catalog_listing_sources
-- Owner: hotel_catalog / VAY-2729 (AI onboarding from an Airbnb link, VAY-2721; decision 8 of
-- 2026-12-18; number from the coordinator, 2026-12-20)
--
-- A new hotel set up by its own AI app from its Airbnb listing: vayada keeps which listing it came
-- from, so the same listing can't set up a second hotel (from any account). One row per property;
-- its listing is cleared (NULL) when an Undo takes it back, and the revision counts every change.
--
-- With it, VAY-2723's "this is my own listing" tick on the AI connect page: who ticked it for the
-- property and when (coordinator, 2026-12-18: one migration with the listing id).
--
-- Additive: two new tables, nothing existing changes, no data is copied. The API login's access
-- comes from the default privileges, no GRANT here.

SET LOCAL lock_timeout = '5s';

CREATE TABLE hotel_catalog.property_listing_sources (
  property_id UUID PRIMARY KEY REFERENCES hotel_catalog.properties(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider = 'airbnb'),
  -- Airbnb's listing number (airbnb.*/rooms/<id>); NULL once taken back.
  listing_id TEXT CHECK (listing_id ~ '^[1-9][0-9]{0,24}$'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  updated_by_user_id UUID NOT NULL REFERENCES identity.users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- One listing, one hotel, across all accounts.
  CONSTRAINT uq_hotel_catalog_property_listing_sources_listing UNIQUE (provider, listing_id)
);

COMMENT ON TABLE hotel_catalog.property_listing_sources IS
  'VAY-2729: the Airbnb listing a new hotel was set up from by its AI app; a listing sets up one hotel.';

CREATE TABLE hotel_catalog.property_own_listing_confirmations (
  property_id UUID PRIMARY KEY REFERENCES hotel_catalog.properties(id) ON DELETE CASCADE,
  confirmed_by_user_id UUID NOT NULL REFERENCES identity.users(id),
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE hotel_catalog.property_own_listing_confirmations IS
  'VAY-2723: who confirmed on the AI connect page that the listings given to their AI app are their own, and when.';
