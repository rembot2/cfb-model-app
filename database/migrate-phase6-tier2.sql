-- Phase 6: Full 9-position depth charts, Opening/Closing Line CLV, and Transfer Portal
-- All changes are additive; no legacy tables are dropped.

ALTER TABLE public.player_ratings
  ADD COLUMN IF NOT EXISTS is_starter boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS conference text;

CREATE INDEX IF NOT EXISTS idx_player_ratings_season_pos_rating
  ON public.player_ratings (season, position, rating DESC);

CREATE INDEX IF NOT EXISTS idx_player_ratings_season_team_pos_depth
  ON public.player_ratings (season, team, position, depth_rank);

ALTER TABLE public.vegas_lines
  ADD COLUMN IF NOT EXISTS opening_home_spread double precision;

ALTER TABLE public.predictions
  ADD COLUMN IF NOT EXISTS opening_home_spread double precision;

ALTER TABLE public.backtest_games
  ADD COLUMN IF NOT EXISTS opening_home_spread double precision;

CREATE TABLE IF NOT EXISTS public.transfer_portal (
  id bigserial PRIMARY KEY,
  season integer NOT NULL,
  player_name text NOT NULL,
  position text,
  origin_team text,
  destination_team text,
  stars integer,
  rating double precision,
  eligibility text,
  transfer_date timestamptz,
  player_rating double precision,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_transfer_portal_season_dest
  ON public.transfer_portal (season, destination_team);

CREATE INDEX IF NOT EXISTS idx_transfer_portal_season_origin
  ON public.transfer_portal (season, origin_team);

CREATE INDEX IF NOT EXISTS idx_transfer_portal_season_pos
  ON public.transfer_portal (season, position);

ALTER TABLE public.transfer_portal ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS public_read_transfer_portal ON public.transfer_portal;
CREATE POLICY public_read_transfer_portal
  ON public.transfer_portal
  FOR SELECT
  TO anon, authenticated
  USING (true);

GRANT SELECT ON public.transfer_portal TO anon, authenticated;
GRANT DELETE ON public.player_ratings, public.transfer_portal, public.vegas_lines TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.transfer_portal_id_seq TO service_role;
