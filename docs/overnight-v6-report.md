# Overnight `v6` Overhaul Morning Audit Report (`Phases 15–20`)

> **Branch:** `v6-overnight-overhaul` (branched cleanly off `main` at `de47176`)  
> **Production safety:** **Zero** writes to live Supabase, **zero** CFBD API calls (`.cache/cfbd/` 100% untouched), **zero** merges to `main`, **zero** Vercel deploys.  
> **Build verification:** `npm run typecheck && npm run build` **PASSED** (0 errors, 16/16 static pages generated).  
> **Final HEAD commit:** `f0dea6d` (`v5.5` — Phases 15–19 committed cleanly; Phase 20 ML weight export honestly held back / not committed per gate rule).

---

## 1. Master Progression Table

Every phase compares against both the previous committed phase and locked `v5.0` (`de47176`). All parameter sweeps and ML CV ran **strictly on `2022–2025`** with **`2026` 100% held-out out-of-sample**.

| Phase / Version | Commit | `2022–25` MAE (`n=3138`) | `2022–25` Pick% | `2022–25` ATS Close / Open | `2026` Full MAE (`n=800`) | `2026` Pick% | `2026` ATS Close / Open | `2026` CLV (avg) | `2026` W1–4 MAE (`n=215`) | `2026` W1–4 ATS Close | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Locked `v5.0` baseline | `de47176` | `12.64` | `70.94%` | `50.02% / 51.19%` | `12.13` | `72.75%` | `49.87% / 53.23%` | `65.8% (+1.06)` | `11.51` | `51.18%` | Baseline |
| Phase 15: Dupes + `OL v5.1` | `5ae04db` | **`12.64`** | `71.03%` | `49.84% / 51.17%` | **`12.13`** | `72.88%` | **`50.32%` / `53.30%`** | `65.7% (+1.04)` | `11.52` | **`52.13%`** | **COMMITTED** |
| Phase 16: `DL v5.2` | `6327d47` | **`12.64`** | `70.91%` | `49.69% / 50.93%` | **`12.09`** | `72.88%` | **`50.57%` / `54.12%`** | `65.4% (+1.04)` | **`11.42`** | **`52.38%`** | **COMMITTED** |
| Phase 17: `LB v5.3` | `591ccd4` | **`12.64`** | `71.03%` | `49.63% / 50.73%` | `12.11` | `73.63%` | `49.49% / 53.74%` | **`66.0% (+1.09)`** | **`11.42`** | `48.82%` | **COMMITTED** |
| Phase 18: `CB v5.4` | `390ba7a` | **`12.64`** | `70.81%` | `49.43% / 50.67%` | `12.12` | **`73.75%`** | `49.49% / 54.26%` | **`66.2% (+1.08)`** | `11.45` | `49.29%` | **COMMITTED** |
| Phase 19: `S v5.5` | `f0dea6d` | **`12.64`** | `70.75%` | `49.54% / 50.67%` | **`12.12`** | `73.63%` | **`50.13%` / `53.93%`** | **`65.9% (+1.08)`** | **`11.45`** | `49.76%` | **COMMITTED** |
| Phase 20: ElasticNet `v6.0` | `REVERTED` | `12.62` (CV `12.73`)* | `71.13%` | `49.38% / 51.33%` | `12.15` (+0.03) | `74.00%` | `50.38% / 52.98%` | — | `11.48` (+0.03) | `52.61%` | **NOT COMMITTED** |

*\*Locked Phase 6 LOSO CV MAE was `12.85`; re-trained `v6.0` ElasticNet improved `2022–2025` LOSO CV MAE to `12.728` (`-0.122 pts`), but ticked `+0.03` higher on sealed `2026` Full (`12.12 → 12.15`) and Wks 1–4 (`11.45 → 11.48`) MAE. Strictly honoring the Phase 20 gate, `lib/model/ml-predict.ts` was left untouched at `v5.0` weights on top of `v5.5` player/unit ratings.*

### Key Diagnostic Discovery Driving Phases 16–19
A raw sparsity and `2022–2025` per-game correlation audit of `.cache/cfbd/v4_weekly/` (`n=152,307` defensive rows in `2022–2025`, `40,904` in `2026`) exposed two structural bugs in `v4.4`:
1. **Severe PBP sparsity shift across seasons:**
   - `pbp_def_run_stops`: **`0.0%` (2022), `0.3%` (2023), `0.4%` (2024)** vs `23.8%` (2025) and `58.8%` (2026). Legacy `IDL` gave this **28% weight**, destroying interior stars (`Mason Graham #143`, `Kenneth Grant #151`, `Peter Woods #239`).
   - `pbp_def_stops`: `9.9%–11.5%` (2022–2024) vs `36.5%` (2025) and `73.5%` (2026).
   - `pbp_pbu`: **negatively correlated** with `ridgePassDefZ` (`CB`: **`-0.0286`**, `S`: **`-0.0126`**).
2. **Tackle-sponge & shutdown-corner paradox (empirically proven on `2022–2025`):**
   - `def_ast` / GP vs `ridgeDefZ`: `EDGE -0.1109`, `IDL -0.0707`, `LB -0.0704`, `CB -0.1135`, `S -0.1157`.
   - `def_tot` / GP vs `ridgeDefZ`: **negative at every position** (`-0.0321` to `-0.1167`).
   - `def_solo` / GP vs `ridgeDefZ`: negative at `LB (-0.0274)`, `CB (-0.0868)`, `S (-0.0942)`.
   - Universal box-score disruption (`def_sacks`, `def_tfl`, `def_hur`, `def_pd`, `def_int`, `def_td`) + `pbp_money_pressures`/`pbp_money_stops`/`pbp_def_epa` were strongly positive across all defensive rooms.

---

## 2. Per-Room Audit Sections (`Phases 15–19`)

### Phase 15 — Duplicate-Player Artifact Cleanup + Offensive Line (`OL v5.1`, commit `5ae04db`)
- **Deduplication scan (`2022–2026` rosters & weekly rows):**
  - Found **2** `"ESPN"` scrape-token rows (`Gideon ESPN Lampron` — 2025 Bowling Green, 2026 Colorado; `id=5086986`), **133** same-team/same-season roster duplicates (`2022: 17, 2023: 36, 2024: 43, 2025: 24, 2026: 13`), and **23** weekly name splits (`Iii Delbert Mimms` / `Delbert Mimms III`, `Jr. Walter Mathis` / `Walter Mathis Jr.`, `Will Johnson`, `Cobee Bryant`, `Ray Davis`, `Bucky Irving`, `Dan Foster Jr.`, `Brandon Lane Jr.`, etc.).
  - Added `cleanPlayerDisplayName()`, updated `normName()` to strip `ESPN|247|Rivals|On3|TBD|NCAA`, and added `dedupeRosterRows()` at ingestion inside `player-engine-v4.ts` (zero cache mutation) plus `idAliasBySeason` remapping for weekly stats.
  - Verified `2026 LB`: `Gideon ESPN Lampron` + `Gideon Lampron` merged cleanly into a single row: **`Gideon Lampron (Colorado LB #1)`**.
- **`OL v5.1` Cycle 1 → Cycle 2 refinement:**
  - Applied clamped `bPri` & `olPrior` `[-1.00, +1.25]` (fixing `Lance Heard pri=1.87`), asymmetric `tierShift` (`Math.max(0, shift)`), and two-stage walk-on reset for returning multi-year OL linemen.
  - Added `lockedStdPreOl` / `lockedStdRosterOl` isolation inside Step 7b so `OL v5.1` causes **exact `0.000000` drift** on all 8 other rooms.
  - **Cycle 2 ablation:** Tested `balanced` (`0.35R+0.25P+0.20L+0.20Sk`: `passOff 0.4491→0.4759`, `net 0.6295→0.6483`, but `2022–25 MAE 12.64→12.65`), `pass_plus` (`12.65 MAE`), and `v50` efficiency (`0.45R+0.25L+0.15P+0.15Sk`: **`12.64 MAE`, `2026 12.13 MAE`, `2026 ATS Close 50.32%`**). Kept `v50` efficiency to strictly hold `2022–25 MAE <= 12.64`.
- **Loopholes (`2024 / 2025 / 2026`):** `bPri > 1.30`: `3/1/1 → 0/0/0` | `bPri < -1.00`: `0/0/0` | `unresetVet`: `0/0/0`.
- **Cross-position drift (`olV51` vs `dedupe-only`, 2022–2026):** `QB: 0 | RB: 0 | WR: 0 | TE: 0 | DL: 0 | LB: 0 | CB: 0 | S: 0` (**`0.000000`** max `|diff|`).
- **Unit correlations (Before → After):**
  - `2022–2025`: `rushOff 0.4942 → 0.4902`, `passOff 0.4491 → 0.4404`, `netRidge 0.6295 → 0.6127` *(minor trade-off from walk-on reset compressing unranked returning starters vs 5-star programs; `balanced` mode gained `+0.0268 passOff` if revisiting post-refit).*
  - `2026`: `rushOff 0.4899 → 0.4855`, `passOff 0.4948 → 0.4927`, `netRidge 0.7229 → 0.7116`.
- **Top 5 `2024`:** `Garrett Dellinger (LSU) 92.58`, `Will Campbell (LSU) 91.89`, `Emery Jones Jr. (LSU) 91.89`, `Josh Conerly Jr. (Oregon) 90.65`, `Tate Ratledge (Georgia) 90.57`
- **Top 5 `2025`:** `Bryce Foster (Kansas) 92.12`, `Samson Okunlola (Miami) 91.73`, `Aamil Wagner (Notre Dame) 90.86`, `Tegra Tshabola (Ohio State) 90.80`, `Billy Schrauth (Notre Dame) 90.21`
- **Final `2026` Top 15 (`OL v5.1`):**
  1. Cayden Green (Missouri) `90.64`
  2. Andrew Gentry (BYU) `89.95`
  3. Andrew Sprague (Michigan) `89.62`
  4. Samson Okunlola (Miami) `89.53`
  5. Roderick Kearney (Florida) `89.32`
  6. Charles Jagusah (Notre Dame) `89.22`
  7. Earnest Greene III (Georgia) `89.08`
  8. Luke Montgomery (Ohio State) `88.87`
  9. PJ Williams (SMU) `88.81`
  10. Gunner Givens (Vanderbilt) `88.73`
  11. Isaiah Garcia (Utah) `88.72`
  12. Cooper Cousins (Penn State) `88.70`
  13. Andrew Babalola (Michigan) `88.66`
  14. Elijah Pritchett (Nebraska) `88.54`
  15. David Sanders Jr. (Tennessee) `88.53`

---

### Phase 16 — Defensive Line (`DL v5.2`, commit `6327d47`)
- **Selected config (`2022–2025` sweep, 8 configs):** `teamDefW=0.40`, `dlAlpha=0.40`, `kPrior=36`, `pbpMode='weighted'`.
- **Changes:** Dropped dead `pbp_def_run_stops` (28% of legacy IDL!) and raw tackle volume; rebuilt `EDGE` & `IDL` around `sacks`, `TFL`, `hurries`, `PD`, `money_pressures`, `money_stops`, `EPA`, opponent-adjusted (`0.20×` FCS discount), `bPri` clamp `[-1.00, +1.25]`, two-stage walk-on reset, asymmetric `tierShift`, P4→P4 transfer continuity (`0.90` discount / `kMult=1.0`), preseason-only `devAgeBump`, tightened `LTD_GP` (`curGp >= 4 && curGp < 0.72 * tG && curSnapsPg >= snapThresh` — eliminated `GP=0 Reggie Grimes`), in-season volume ramp + backup cap, and `lockedStdPreDef` isolation.
- **Unit correlations (Before → After):**
  - `2022–2025`: `rRushDef 0.5870 → 0.6994 (+0.1124)`, `rPassDef 0.5911 → 0.7221 (+0.1310)`, **`rDef 0.6913 → 0.8324 (+0.1411)`**, `netRidge 0.6945 → 0.7969 (+0.1024)`.
  - `2026` (OOS): `rRushDef 0.6158 → 0.7545 (+0.1387)`, `rPassDef 0.5322 → 0.6983 (+0.1661)`, **`rDef 0.7046 → 0.8628 (+0.1582)`**, `netRidge 0.6478 → 0.7928 (+0.1450)`.
- **Loopholes (`2024 / 2025 / 2026`):** `top25GpLe3`: `1 / 0 / 0` | `top25Inj`: `3 / 3 / 4` | `top60LowVol`: `6 / 9 / 1` | `bPri > 1.30`: `0 / 0 / 0`.
- **Drift vs Phase 15:** `QB/RB/WR/TE/OL/LB/S`: **`0` (`0.000000`)**. `CB`: 2 exact-tie rows (`2024 Ball State Jordan Suggs/Davis 69.81`).
- **Reality anchors & eye-test:** `Abdul Carter` `#7 → #2` (`93.38`), `Mykel Williams` **`#100 → #24`** (`+76` spots), `Mason Graham` **`#143 → #83`** (`+60` spots), `Kenneth Grant` **`#151 → #94`** (`+57` spots), `Mike Green` cooled `97.49 → 92.07` (`#1 → #4`), `Colin Simmons` `#1` in both `2024` & `2025`, `Dylan Stewart` `#39 → #32`, `Peter Woods` `#239 → #197`.
- **Top 5 `2024`:** `Colin Simmons (Texas EDGE) 93.74`, `Abdul Carter (Penn State EDGE) 93.38`, `JT Tuimoloau (Ohio State EDGE) 92.70`, `Mike Green (Marshall EDGE) 92.07`, `Eric O'Neill (JMU EDGE) 91.42`
- **Top 5 `2025`:** `Colin Simmons (Texas EDGE) 95.44`, `Taylor Wein (Oklahoma EDGE) 94.31`, `Nadame Tucker (WMU EDGE) 94.27`, `Caden Curry (Ohio State EDGE) 93.96`, `Rueben Bain Jr. (Miami EDGE) 93.77`
- **Final `2026` Top 15 (`DL v5.2`):**
  1. Colin Simmons (Texas EDGE) `97.17`
  2. A.J. Holmes Jr. (Texas Tech IDL) `94.80`
  3. Boubacar Traore (Notre Dame EDGE) `94.62`
  4. Princewill Umanmielen (LSU EDGE) `94.53`
  5. Stephen Daley (Indiana IDL) `94.06`
  6. Sahir West (UCLA IDL) `93.23`
  7. Jordan Ross (LSU EDGE) `93.11`
  8. Xavier Gilliam (Tennessee EDGE) `92.98`
  9. Nick James (Pittsburgh IDL) `92.88`
  10. Andrew Zock (Toledo EDGE) `92.27`
  11. David Stone (Oklahoma IDL) `92.22`
  12. Mi'Quise Humphrey-Grace (Kentucky IDL) `91.89`
  13. John Henry Daley (Michigan EDGE) `91.37`
  14. Marquise Lightfoot (Miami EDGE) `91.11`
  15. Taylor Wein (Oklahoma EDGE) `90.85`

---

### Phase 17 — Linebackers (`LB v5.3`, commit `591ccd4`)
- **Selected config (`2022–2025` sweep, 8 configs):** `teamDefW=0.45`, `lbAlpha=0.45`, `kPrior=40`, `pbpMode='weighted'`, plus `curGp <= 3` non-injured cap at `81.5` (closed `Malick Sylla GP=2`!).
- **Changes:** Eliminated bad-defense tackle-sponge bias (zero `def_tot` / `def_ast` / `pbp_def_run_stops`); weighted `TFL`, `sacks`, `hurries`, `money_pressures`, `money_stops`, `EPA`, `PD`, shrunk `INT+TD`, and `teamRushDef/teamPassDef`.
- **Unit correlations (Before → After):**
  - `2022–2025`: `rRushDef 0.5446 → 0.7183 (+0.1737)`, `rPassDef 0.4492 → 0.6812 (+0.2320)`, **`rDef 0.5867 → 0.8157 (+0.2290)`**, `netRidge 0.5815 → 0.7839 (+0.2024)`.
  - `2026` (OOS): `rRushDef 0.6813 → 0.8048 (+0.1235)`, `rPassDef 0.5218 → 0.7397 (+0.2179)`, **`rDef 0.7007 → 0.9017 (+0.2010)`**, `netRidge 0.5842 → 0.7956 (+0.2114)`.
- **Loopholes (`2024 / 2025 / 2026`):** **`top25GpLe3`: `0 / 0 / 0`** | `top25Inj`: `1 / 1 / 6` | `bPri > 1.30`: `0 / 0 / 0` | G5s in `2024–2025` Top 15: **`5 / 9 → 0 / 0`!**
- **Drift vs Phase 16:** `QB/RB/WR/TE/OL/DL/S`: **`0` (`0.000000`)**. `CB`: 2 rows (`2022 Kansas State` `LB→CB` reclass before `legacyDefProdZ` was added in Phase 18).
- **Reality anchors & eye-test:** `CJ Allen` **`#150 → #38`** (`+112` spots), `Danny Stutsman` **`#112 → #39`** (`+73` spots), `Whit Weeks` **`#105 → #40`** (`+65` spots), `Sonny Styles` **`#45 → #15`** (`+30` spots), `Jalon Walker` `#10 → #3`, `Jihaad Campbell` `#23 → #17`, `Barrett Carter` `#19 → #16`, `Anthony Hill` `#15 → #9` (`2025`), `#1` (`2024`).
- **Top 5 `2024`:** `Anthony Hill Jr. (Texas) 93.84`, `Suntarine Perkins (Ole Miss) 93.30`, `Jalon Walker (Georgia) 92.79`, `Kyle Louis (Pittsburgh) 92.56`, `Cody Simon (Ohio State) 91.33`
- **Top 5 `2025`:** `David Bailey (Texas Tech) 96.25`, `Xavier Atkins (Auburn) 95.13`, `Rasheem Biles (Pittsburgh) 92.86`, `Jack Kelly (BYU) 91.74`, `Romello Height (Texas Tech) 91.70`
- **Final `2026` Top 15 (`LB v5.3` — 15/15 P4):**
  1. Rasheem Biles (Texas) `95.94`
  2. Shadarius Toodle (Auburn) `94.65`
  3. Xavier Atkins (Auburn) `94.46`
  4. Teitum Tuioti (Oregon) `93.08`
  5. Owen Heinecke (Oklahoma) `92.34`
  6. Yhonzae Pierre (Alabama) `92.28`
  7. Tony Rojas (Penn State) `91.94`
  8. Matayo Uiagalelei (Oregon) `91.79`
  9. Sammy Omosigho (UCLA) `91.51`
  10. Jayden Woods (Florida) `91.21`
  11. Arion Carter (Tennessee) `91.05`
  12. Chris Cole (Georgia) `91.03`
  13. Elijah Melendez (Auburn) `90.79`
  14. LaDamion Guyton (Texas Tech) `90.64`
  15. Rolijah Hardy (Indiana) `90.50`

---

### Phase 18 — Cornerbacks (`CB v5.4`, commit `390ba7a`)
- **Selected config (`2022–2025` sweep, 8 configs):** `teamDefW=0.50`, `cbAlpha=0.45`, `kPrior=34`, `depthWeights=[0.36, 0.28, 0.20, 0.08, 0.08]`, `pbpMode='weighted'`.
- **Changes:** Solved shutdown-corner low-tackle paradox (zero `def_tot`/`def_ast`/`def_solo`) and dropped negatively correlated `pbp_pbu` (`-0.0286`); weighted shrunk `INT+TD`, `PD`, `EPA`, `def_td`, `TFL`, `money_stops`, and strong `teamPassDef` context. Added `legacyDefProdZ` on `SeasonScoredStat` to eliminate `CB↔S` reclassification drift completely!
- **Unit correlations (Before → After):**
  - `2022–2025`: **`rPassDef 0.6993 → 0.8190 (+0.1197)`**, `rDef 0.6837 → 0.7839 (+0.1002)`, `netRidge 0.7057 → 0.7828 (+0.0771)`.
  - `2026` (OOS): **`rPassDef 0.7289 → 0.8467 (+0.1178)`**, `rDef 0.7456 → 0.8387 (+0.0931)`, `netRidge 0.7243 → 0.7647 (+0.0404)`.
- **Loopholes (`2024 / 2025 / 2026`):** **`top25GpLe3`: `0 / 0 / 0`** | `top25Inj`: `4 / 3 / 1` | `bPri > 1.30`: `0 / 0 / 0`.
- **Drift vs Phase 17:** **`QB: 0 | RB: 0 | WR: 0 | TE: 0 | OL: 0 | DL: 0 | LB: 0 | S: 0`** (**EXACT `0.000000` across ALL 8 other rooms!**).
- **Reality anchors & eye-test:** `D'Angelo Ponds` **`#45 → #6`** (`+39` spots), `Trey Amos` **`#92 → #57`** (`+35` spots), `Cormani McClain (GP=2)` purged from Top 25; **15/15 P4** in `2024` & `2026` Top 15!
- **Top 5 `2024`:** `Christian Gray (Notre Dame) 95.02`, `Will Johnson (Michigan) 93.84`, `Benjamin Morrison (Notre Dame) 92.44`, `Leonard Moore (Notre Dame) 92.37`, `Jordan Hancock (Ohio State) 91.23`
- **Top 5 `2025`:** `Christian Gray (Notre Dame) 95.79`, `Leonard Moore (Notre Dame) 95.68`, `Dallas Golden (Notre Dame) 91.21`, `Brandon Finney Jr. (Oregon) 91.05`, `Davison Igbinosun (Ohio State) 90.67`
- **Final `2026` Top 15 (`CB v5.4` — 15/15 P4):**
  1. Devon Jordan (Baylor) `93.88`
  2. Elliot Washington II (Clemson) `92.69`
  3. Leonard Moore (Notre Dame) `92.27`
  4. Derrick Barksdale (UCLA) `91.67`
  5. Kaleb Beasley (Louisville) `91.59`
  6. DJ Pickett (LSU) `91.14`
  7. Evan Johnson (BYU) `90.48`
  8. Scooter Jackson (UCLA) `90.46`
  9. Christian Gray (Notre Dame) `90.43`
  10. PJ Woodland (LSU) `89.94`
  11. Elijah Davis (Utah) `89.87`
  12. Jayden Sanders (Notre Dame) `89.73`
  13. Ja'Keem Jackson (LSU) `89.67`
  14. Graceson Littleton (Texas) `89.65`
  15. Bryce West (Wisconsin) `89.60`

---

### Phase 19 — Safeties (`S v5.5`, commit `f0dea6d`)
- **Selected config (`2022–2025` sweep, 8 configs):** `teamDefW=0.50`, `sAlpha=0.45`, `kPrior=36`, `pbpMode='weighted'`.
- **Changes:** Balanced coverage playmaking (`INT`, `EPA`, `PD`, `def_td`) with run-support disruption (`money_pressures`, `money_stops`, `TFL`) and `teamPassDef/teamRushDef`; zero raw tackle-sponge (`def_tot` `-0.1167`), zero `pbp_pbu` / `pbp_def_run_stops`; `legacyDefProdZ` cross-position lock on `pos !== 'S' && h.pos === 'S'`.
- **Unit correlations (Before → After):**
  - `2022–2025`: **`rPassDef 0.6504 → 0.8213 (+0.1709)`**, `rRushDef 0.3921 → 0.6246 (+0.2325)`, **`rDef 0.6150 → 0.8435 (+0.2285)`**, `netRidge 0.6413 → 0.8034 (+0.1621)`.
  - `2026` (OOS): **`rPassDef 0.6064 → 0.8191 (+0.2127)`**, `rRushDef 0.4359 → 0.6779 (+0.2420)`, **`rDef 0.6305 → 0.8765 (+0.2460)`**, `netRidge 0.5513 → 0.7933 (+0.2420)`.
- **Loopholes (`2024 / 2025 / 2026`):** **`top25GpLe3`: `0 / 0 / 0`** | `top25Inj`: `2 / 1 / 1` | `bPri > 1.30`: `0 / 0 / 0`.
- **Drift vs Phase 18:** **`QB: 0 | RB: 0 | WR: 0 | TE: 0 | OL: 0 | DL: 0 | LB: 0 | CB: 0`** (**EXACT `0.000000` across ALL 8 other rooms!**).
- **Reality anchors & eye-test:** `Caleb Downs` **`#40 → #6`** (`2024`) and **`#74 → #8`** (`2025`, `+66` spots!), `Malaki Starks` **`#31 → #12`**, `Nick Emmanwori` **`#80 → #32`** (`+48` spots!), `KJ Bolden` **`#55 → #26`**, `A.J. Haulcy` **`#73 → #50`**; **15/15 P4** in `2025` Top 15!
- **Top 5 `2024`:** `Xavier Watts (Notre Dame) 96.32`, `Andrew Mukuba (Texas) 92.71`, `Adon Shuler (Notre Dame) 92.62`, `Billy Bowman Jr. (Oklahoma) 91.84`, `Keon Sabb (Alabama) 91.07`
- **Top 5 `2025`:** `Brauntae Johnson (Notre Dame) 94.95`, `Jakobe Thomas (Miami) 94.41`, `Adon Shuler (Notre Dame) 93.13`, `Keionte Scott (Miami) 92.89`, `Eli Bowen (Oklahoma) 92.02`
- **Final `2026` Top 15 (`S v5.5`):**
  1. Dejuan Lane (Tennessee) `96.74`
  2. Jelani McDonald (Texas) `94.35`
  3. Luke Talich (Notre Dame) `92.76`
  4. Alex McLaughlin (Washington) `92.46`
  5. Peyton Bowen (Oklahoma) `92.13`
  6. Ty Benefield (LSU) `92.06`
  7. Dwayne McDougle III (Nebraska) `90.90`
  8. Austin Brawley (New Mexico) `90.81`
  9. Jackson Bennee (Utah) `90.81`
  10. Davon Benjamin (Oregon) `90.49`
  11. Faletau Satuala (BYU) `89.73`
  12. Demello Jones (Georgia) `89.63`
  13. KJ Bolden (Georgia) `89.61`
  14. Micah Gifford (Baylor) `89.56`
  15. Amare Ferrell (Indiana) `89.28`

*(Note: `Michael Taaffe` at Texas is listed as `DB` at `189 lbs`, placing him in the CB bucket via `<= 189` weight rule; `Travis Hunter` is listed as `WR` in CFBD single-position rosters.)*

---

## 3. Canary Zero-Leakage Proof Table (`v5.5` Full Pipeline)

Corrupted **Week 10** game stats (`ppa_off`, `rush_ppa_off`, `pass_ppa_off`, `success_off`, `pts_per_drive_off`) AND every **Week 10** weekly player row (`+500 pass yds`, `+8 TD`, `+9 sacks`, `+12 TFL`, `+5 INT`, `+15 def EPA`, etc.) in memory for both `2025` and `2026`:

| Season | Weeks | Max Spread Diff | Max Team Diff | Max Unit Diff | Max Player Diff | Max `depthRank` Diff | Result |
|---|---|---:|---:|---:|---:|---:|---|
| `2025` | `W1–W10` | `0.000000000` | `0.000000000` | `0.000000000` | `0.000000000` | `0` | **PASS (10/10)** |
| `2025` | `W11` (control) | `3.230287291` | `14.750000000` | `5.660000000` | `999.000000000` | `999` | **PASS (CONTROL)** |
| `2026` | `W1–W10` | `0.000000000` | `0.000000000` | `0.000000000` | `0.000000000` | `0` | **PASS (10/10)** |
| `2026` | `W11` (control) | `6.662568386` | `13.670000000` | `6.870000000` | `999.000000000` | `999` | **PASS (CONTROL)** |

### `team-display-scale.ts` Verification (`2022–2026`, `n=690` FBS team-seasons under `v5.5`)
| Column | Mean | Min | Max | Teams at `100.0` |
|---|---:|---:|---:|---:|
| `composite` | `75.00` | `55.16` | `97.91` | **`0`** |
| `off` | `75.06` | `52.97` | `98.07` | **`0`** |
| `def` | `74.94` | `51.44` | `95.64` | **`0`** |
| `rushOff` | `75.22` | `58.02` | `93.93` | **`0`** |
| `passOff` | `74.90` | `52.84` | `97.65` | **`0`** |
| `rushDef` | `74.88` | `55.13` | `93.83` | **`0`** |
| `passDef` | `75.02` | `46.49` | `96.21` | **`0`** |

---

## 4. Phase 20 ElasticNet Weight Diff (`v5.0` vs. Candidate `v6.0`, **NOT COMMITTED**)

Strict `2022–2025` LOSO CV grid (54 ElasticNet + 7 Ridge configs; **zero `2026` data touched during model selection**) selected **`ElasticNet(alpha=0.4, l1_ratio=0.95)`** (`17 / 34` non-zero features, `winProbSlope = 0.110956181787`, **`2022–2025` LOSO CV MAE = `12.728`** vs locked Phase 6 `12.85`).

| Feature | Locked `v5.0` | Candidate `v6.0` EN | Delta |
|---|---:|---:|---:|
| `is_home_site` | `2.214061` | `2.202310` | `-0.011751` |
| `composite_diff` | `0.338207` | `0.392758` | `+0.054551` |
| `off_diff` | `0.186530` | `0.159141` | `-0.027388` |
| `rush_def_diff` | `0.070767` | `0.049853` | `-0.020914` |
| `pass_adv` | `0.062778` | `0.029345` | `-0.033432` |
| `rush_adv` | `0.000000` | `0.014997` | `+0.014997` |
| `overall_adv` | `0.541934` | `0.507439` | `-0.034496` |
| **`unit_rush_def_diff`** | **`0.000000`** | **`0.184251`** | **`+0.184251`** |
| **`qb_diff`** | **`-0.030494`** | **`+0.060432`** | **`+0.090926`** |
| `lb_diff` | `0.059473` | `0.001552` | `-0.057921` |
| `off_ret_diff` | `1.590558` | `2.015862` | `+0.425304` |
| `def_ret_diff` | `3.945484` | `4.994505` | `+1.049021` |
| `def_coach_vot_diff` | `0.497170` | `0.820408` | `+0.323237` |
| `games_played_diff` | `-0.464133` | `-0.496371` | `-0.032238` |
| `service_academy_diff` | `0.000000` | `0.921502` | `+0.921502` |
| `early_x_unit_composite_diff` | `0.429636` | `0.199829` | `-0.229807` |
| `late_x_inseason_diff` | `0.088848` | `0.000000` | `-0.088848` |
| `early_x_def_ret_diff` | `8.710213` | `9.669588` | `+0.959375` |

**Why Phase 20 was NOT committed:** Although `v6.0` improved `2022–2025` LOSO CV (`12.85 → 12.73`), boosted `2026` pick% (`73.62% → 74.00%`), `2026` ATS Close (`50.13% → 50.38%`), and `2026` W1–4 ATS Close (`49.76% → 52.61%`), and notably lifted `unit_rush_def_diff` (`+0.184`) and flipped `qb_diff` positive (`+0.060`), it slightly regressed sealed `2026` Full MAE (`12.12 → 12.15`) and W1–4 MAE (`11.45 → 11.48`). Per the strict Phase 20 gate, `lib/model/ml-predict.ts` was left untouched at `v5.0` weights. *(Optionally worth reviewing in the morning if you prefer higher pick%/ATS Close & `qb_diff > 0` over `+0.03` MAE.)*

---

## 5. Morning Approval Instructions

Everything is staged cleanly on `v6-overnight-overhaul`. **Live Supabase, `main`, and Vercel are 100% untouched.**

To inspect and deploy `v5.5` when ready:
```bash
git log --oneline main..v6-overnight-overhaul
git diff --stat main..v6-overnight-overhaul

# Once approved:
git checkout main
git merge --no-ff v6-overnight-overhaul
git push origin main
npx tsx scripts/sync-v2-supabase.ts   # LIVE Supabase sync (review --dry-run first if desired)
```
