-- Phase 7: v4 Player Engine additive columns on public.player_ratings
ALTER TABLE public.player_ratings
  ADD COLUMN IF NOT EXISTS preseason_rating double precision,
  ADD COLUMN IF NOT EXISTS est_snaps_pg double precision,
  ADD COLUMN IF NOT EXISTS games_played integer,
  ADD COLUMN IF NOT EXISTS sub_position text,
  ADD COLUMN IF NOT EXISTS injury_limited boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_through_week integer;
