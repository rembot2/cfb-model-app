# Project: College Football Ratings Model

## Overview
This project calculates custom ratings for college football teams using a mathematical formula, stores the inputs and outputs in Supabase, and displays them on a web app deployed on Vercel.

## Tech Stack & Structure
- **Rating Engine / Scripts:** [e.g., Python / Node.js — located in `/scripts` or `/model`]
- **Database:** Supabase (PostgreSQL)
- **Frontend:** [e.g., Next.js / React / Vite] deployed on Vercel
- **Environment:** Local secrets are in `.env` / `.env.local` (never commit or expose service role keys to the frontend).

## Rating Formula Rules
- **Source of Truth:** The core rating calculation lives in `[path/to/formula-file]`.
- **Math Integrity:** Never alter formula weights, normalization logic, or rounding rules unless explicitly asked. If you spot a potential math bug, flag it and explain before changing it.
- **Reproducibility:** Any change to the rating calculation should be verifiable against sample teams/outputs before pushing to Supabase.

## Supabase Database Rules
- **Tables:**
  - `[table_1]`: [e.g., raw team stats / recruiting / roster inputs]
  - `[table_2]`: [e.g., calculated team ratings and rankings]
- **Safety:** Always inspect the current live schema via the Supabase plugin before writing queries or migrations.
- **No Destructive Actions:** Never run `DROP`, `TRUNCATE`, or destructive schema changes without asking for confirmation first.

## Vercel & Frontend Rules
- Keep frontend data fetching aligned with the exact column names in Supabase.
- Before finishing a frontend edit, run the local build/lint check (e.g., `npm run build`) to make sure it won't fail when Vercel deploys.

## Workflow Preferences
- Keep explanations concise and direct.
- When making multi-file changes, list the files you plan to touch first.
