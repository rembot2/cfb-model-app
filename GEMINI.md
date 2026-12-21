# Project: College Football Ratings Model

## Overview
This project calculates custom ratings for college football teams using a mathematical formula, stores the inputs and outputs in Supabase, and displays them on a web app deployed on Vercel.

## Tech Stack & Structure
- **Rating Engine / Scripts:** TypeScript / Node.js (`tsx`) — model logic in `lib/model/`, data fetchers in `lib/data/` (`cfbd.ts`, `on3.ts`, `coach-stats.ts`, `monte-carlo-2025.ts`), backend update pipeline in `lib/jobs/run-update.ts`, CLI entry points in `scripts/run-update.ts` (`npm run job:update`) and `scripts/run-full-optimizer.ts` (`npm run job:full-optimizer`), and GitHub Actions workflows in `.github/workflows/` (`refresh-model.yml`, `recalculate-ratings.yml`, `rebuild-backtests.yml`, `full-optimizer.yml`). Legacy Google Apps Script reference code lives in `legacy/apps-script/`.
- **Database:** Supabase (PostgreSQL 17, project **Phillips-David Model**, ref `jakonxozyxphmvzkcfys`, region `us-west-2`); client/queries/mappers in `lib/db/` (`client.ts`, `queries.ts`, `mappers.ts`); SQL schema/migrations/seeds in `database/` (`schema.sql`, `migrate-*.sql`, `seed-*.sql`).
- **Frontend:** Next.js `^14.2.0` (App Router) + React `^18.3.0` + TypeScript `^5.5.0` (`@supabase/supabase-js` `^2.45.0`, `zod` `^3.23.8`), deployed on Vercel. Pages and API routes live in `app/`; shared UI components live in `components/`.
- **Environment:** Local secrets are in `.env` / `.env.local` (never commit or expose service role keys to the frontend).

## Rating Formula Rules
- **Source of Truth:** The core rating calculation lives in `lib/model/ratings.ts` (`calculateTeamRatings`). Related model modules:
  - `lib/model/predict.ts`: spread/margin prediction, matchup advantages, and Vegas grading (`predictGame`, `calculateMatchupAdvantages`, `calibrateModelMargin`, `gradeModelVsVegas`)
  - `lib/model/evaluate.ts`: backtest evaluation and summary metrics
  - `lib/model/optimizer.ts`: weight/calibration grid search (`optimizeWeights`)
  - `lib/model/score-projection.ts`: multiplicative score projections (`projectMatchupScore`, `buildLeagueContext`)
  - `lib/model/win-probability.ts`: calibrated win probabilities (`calibrateWinProbability`)
  - `lib/model/math.ts` & `lib/model/types.ts`: shared math helpers and types
  - Active weights/boosts/ramp parameters are loaded from `public.model_configs` (`is_active = true`).
- **Math Integrity:** Never alter formula weights, normalization logic, or rounding rules unless explicitly asked. If you spot a potential math bug, flag it and explain before changing it.
- **Reproducibility:** Any change to the rating calculation should be verifiable against sample teams/outputs before pushing to Supabase.

## Supabase Database Rules
- **Tables:** Live `public` schema tables (exact column names; primary key is `id` unless noted):
  - **Core inputs & config**
    - `public.teams` (RLS on): `id`, `school` (unique), `conference`, `classification`, `is_power`, `created_at`, `updated_at`
    - `public.games` (RLS on): `id`, `cfbd_game_id` (unique), `season`, `week`, `season_type`, `home_team`, `away_team`, `home_points`, `away_points`, `start_date`, `neutral_site`, `completed`, `created_at`, `updated_at`, `model_week`
    - `public.team_game_stats` (RLS on; FK `game_id → public.games.id`): `id`, `game_id`, `cfbd_game_id`, `season`, `week`, `team`, `opponent`, `is_home`, `ppa_off`, `ppa_def`, `success_off`, `success_def`, `pts_per_drive_off`, `pts_per_drive_def`, `rush_ppa_off`, `rush_ppa_def`, `pass_ppa_off`, `pass_ppa_def`, `rush_rate_off`, `pass_rate_off`, `raw`, `created_at`, `updated_at`, `model_week`, `season_type`
    - `public.roster_players` (RLS on): `id`, `season`, `team`, `player_name`, `position`, `rating`, `class_year`, `source`, `raw`, `created_at`, `updated_at`
    - `public.on3_roster_sources` (RLS on): `id`, `season`, `team`, `url`, `enabled`, `created_at`, `updated_at`
    - `public.coach_configs` (RLS on): `id`, `team` (unique), `coach_name`, `tier`, `hire_year`, `off_tendency`, `def_tendency`, `preseason_override`, `notes`, `source`, `updated_at`, `offense_rating`, `defense_rating`, `development_rating` (note: only `coach_name`, `hire_year`, `offense_rating`, `defense_rating`, and `development_rating` are actively used by the rating formula)
    - `public.returning_production` (PK: `season, team`; **RLS off**; not in `database/schema.sql`): `season`, `team`, `percent_ppa`, `percent_pass_ppa`, `percent_rush_ppa`, `usage`, `off_rank`, `def_rank`, `ret_prod`, `off_ret`, `def_ret`
    - `public.model_configs` (RLS on): `id`, `name` (unique), `pass_weight`, `rush_weight`, `overall_weight`, `composite_weight`, `points_per_rating`, `home_field`, `margin_shrink`, `max_margin`, `is_active`, `created_at`, `updated_at`, `coach_offense_boost`, `coach_defense_boost`, `coach_development_boost`, `rating_recency_weight`, `rating_talent_weight`, `rating_historical_position_weight`, `rating_preseason_position_weight`, `rating_talent_ramp_weeks`
  - **Model outputs, backtests & optimizer**
    - `public.ratings` (RLS on): `id`, `season`, `team`, `off_rating`, `def_rating`, `composite`, `games`, `rush_off_rating`, `pass_off_rating`, `rush_def_rating`, `pass_def_rating`, `qb_rating`, `rb_rating`, `wr_rating`, `te_rating`, `ol_rating`, `dl_rating`, `lb_rating`, `cb_rating`, `s_rating`, `k_rating`, `p_rating`, `source_sheet`, `synced_at`, `source`, `off_rating_delta`, `def_rating_delta`, `composite_delta`, `pass_rate`
    - `public.predictions` (RLS on): `id`, `season`, `week`, `home_team`, `away_team`, `model_spread`, `model_home_margin`, `predicted_favorite`, `predicted_margin`, `pass_adv`, `rush_adv`, `overall_adv`, `composite_adv`, `vegas_spread`, `model_vegas_diff`, `model_vegas_pick`, `created_at`, `updated_at`, `ml_home_margin`, `ml_win_prob_home`
    - `public.backtest_games` (RLS on): `id`, `season`, `week`, `home_team`, `away_team`, `vegas_spread`, `model_spread`, `model_vegas_diff`, `model_vegas_pick`, `model_vegas_result`, `model_vegas_ats_margin`, `home_pts`, `away_pts`, `home_margin`, `actual_result`, `home_composite`, `away_composite`, `home_off`, `home_def`, `home_rush_off`, `home_rush_def`, `home_pass_off`, `home_pass_def`, `away_off`, `away_def`, `away_rush_off`, `away_rush_def`, `away_pass_off`, `away_pass_def`, `predicted_favorite`, `predicted_margin`, `model_home_margin`, `actual_winner`, `actual_win_margin`, `margin_error`, `error_bucket`, `pick_result`, `home_games_used`, `away_games_used`, `synced_at`, `week_label`, `ml_home_margin`, `ml_win_prob_home`
    - `public.backtest_summary` (RLS on): `id`, `season`, `week`, `games`, `picks_correct`, `picks_wrong`, `pick_pct`, `avg_margin_error`, `median_margin_error`, `within_3`, `within_3_pct`, `within_7`, `within_7_pct`, `within_10`, `within_10_pct`, `avg_predicted_margin`, `avg_actual_margin`, `vegas_games`, `avg_model_vegas_diff`, `avg_abs_model_vegas_diff`, `vegas_edge_plays`, `vegas_edge_wins`, `vegas_edge_losses`, `vegas_edge_pushes`, `vegas_edge_win_pct`, `synced_at`
    - `public.weight_optimizer` (RLS on): `id`, `rank` (unique), `use_this`, `pass_weight`, `rush_weight`, `overall_weight`, `composite_weight`, `points_per_rating`, `home_field`, `margin_shrink`, `max_margin`, `train_games`, `train_pick_pct`, `train_avg_error`, `train_rmse`, `train_corr`, `train_score`, `holdout_games`, `holdout_pick_pct`, `holdout_avg_error`, `holdout_rmse`, `holdout_corr`, `holdout_within_3_pct`, `holdout_within_7_pct`, `holdout_within_10_pct`, `holdout_avg_pred_margin`, `holdout_avg_actual_margin`, `holdout_vegas_games`, `holdout_avg_model_vegas_diff`, `holdout_score`, `all_games`, `all_pick_pct`, `all_avg_error`, `all_rmse`, `all_corr`, `all_score`, `stability_penalty`, `final_score`, `synced_at`, `coach_offense_boost`, `coach_defense_boost`, `coach_development_boost`, `rating_talent_ramp_weeks`
    - `public.model_buckets` (RLS on): `id`, `bucket_type`, `bucket`, `games`, `picks_correct`, `picks_wrong`, `pick_pct`, `avg_margin_error`, `median_margin_error`, `within_3`, `within_3_pct`, `within_7`, `within_7_pct`, `within_10`, `within_10_pct`, `avg_predicted_margin`, `avg_actual_margin`, `synced_at`
  - **Job & sync logs**
    - `public.job_runs` (RLS on): `id`, `job_name`, `status`, `message`, `metadata`, `started_at`, `finished_at`
    - `public.sync_runs` (RLS on; legacy, not in `database/schema.sql`): `id`, `status`, `message`, `ratings_count`, `backtest_games_count`, `summary_count`, `optimizer_count`, `buckets_count`, `started_at`, `finished_at`
  - **Player-level tables (live in Supabase, not in `database/schema.sql`, all currently RLS off)**
    - `public.player_rosters` (**RLS off**): `id`, `cfbd_id`, `season`, `team`, `name`, `first_name`, `last_name`, `position`, `height`, `weight`, `jersey`, `home_city`, `home_state`, `home_country`, `join_key` (unique), `raw`, `updated_at`
    - `public.player_season_stats_long` (**RLS off**): `id`, `season`, `team`, `conference`, `player_name`, `cfbd_id`, `category`, `stat_type`, `stat_value`, `join_key`, `updated_at`
    - `public.player_season_stats_wide` (**RLS off**): `id`, `season`, `team`, `player_name`, `cfbd_id`, `position`, `join_key` (unique), `stats`, `updated_at`
    - `public.player_ppa` (**RLS off**): `id`, `season`, `team`, `conference`, `player_name`, `cfbd_id`, `position`, `countable_plays`, `ppa_all`, `join_key` (unique), `updated_at`
    - `public.player_usage` (**RLS off**): `id`, `season`, `team`, `conference`, `player_name`, `cfbd_id`, `position`, `usage_all`, `join_key` (unique), `updated_at`
    - `public.players_master` (PK: `player_id`; **RLS off**): `player_id`, `canonical_name`, `position`, `first_season`, `last_season`, `teams`, `join_keys`, `notes`, `updated_at`
- **Safety:** Always inspect the current live schema via the Supabase plugin before writing queries or migrations.
- **No Destructive Actions:** Never run `DROP`, `TRUNCATE`, or destructive schema changes without asking for confirmation first.

## Vercel & Frontend Rules
- Keep frontend data fetching aligned with the exact column names in Supabase.
- Before finishing a frontend edit, run the local build/lint check (e.g., `npm run build`) to make sure it won't fail when Vercel deploys.

## Workflow Preferences
- Keep explanations concise and direct.
- When making multi-file changes, list the files you plan to touch first.
