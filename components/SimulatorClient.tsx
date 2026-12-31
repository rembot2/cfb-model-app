'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  runCfpBracketMonteCarlo,
  runSeasonMonteCarlo,
  type CfpFormat,
  type CfpOddsRow,
  type SeasonProjectionRow,
  type SimGame,
  type SimTeam
} from '@/lib/model/simulator';

const ITERATIONS = 10000;

export function SimulatorClient({
  season,
  teams,
  games
}: {
  season: number;
  teams: SimTeam[];
  games: SimGame[];
}) {
  const [tab, setTab] = useState<'season' | 'cfp'>('season');
  const [seasonMode, setSeasonMode] = useState<'full' | 'remaining'>('full');
  const [cfpFormat, setCfpFormat] = useState<CfpFormat>('12');
  const [confFilter, setConfFilter] = useState('ALL');
  const [simSeed, setSimSeed] = useState(0);
  const [seasonRows, setSeasonRows] = useState<SeasonProjectionRow[]>([]);
  const [cfpRows, setCfpRows] = useState<CfpOddsRow[]>([]);
  const [customSeeds, setCustomSeeds] = useState<string[]>(() => teams.slice(0, 24).map(t => t.team));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCustomSeeds(teams.slice(0, 24).map(t => t.team));
  }, [teams]);

  const conferences = useMemo(() => {
    const s = new Set<string>();
    for (const t of teams) if (t.conference) s.add(t.conference);
    return ['ALL', ...[...s].sort()];
  }, [teams]);

  const teamByName = useMemo(() => {
    const m = new Map<string, SimTeam>();
    for (const t of teams) m.set(t.team, t);
    return m;
  }, [teams]);

  useEffect(() => {
    setBusy(true);
    const id = requestAnimationFrame(() => {
      const sRows = runSeasonMonteCarlo(teams, games, ITERATIONS, seasonMode, cfpFormat === '24' ? 24 : 12);
      setSeasonRows(sRows);

      const seededObjs = customSeeds
        .map(name => teamByName.get(name))
        .filter((t): t is SimTeam => Boolean(t));
      setCfpRows(runCfpBracketMonteCarlo(seededObjs, cfpFormat, ITERATIONS));
      setBusy(false);
    });
    return () => cancelAnimationFrame(id);
  }, [teams, games, seasonMode, cfpFormat, simSeed, customSeeds, teamByName]);

  const filteredSeasonRows = useMemo(() => {
    return seasonRows.filter(r => confFilter === 'ALL' || r.conference === confFilter);
  }, [seasonRows, confFilter]);

  function updateSeed(idx: number, teamName: string) {
    setCustomSeeds(prev => {
      const next = prev.slice();
      const existingIdx = next.indexOf(teamName);
      if (existingIdx >= 0 && existingIdx !== idx) {
        next[existingIdx] = next[idx];
      }
      next[idx] = teamName;
      return next;
    });
  }

  const slotCount = cfpFormat === '12' ? 12 : 24;
  const byeCount = cfpFormat === '12' ? 4 : 8;

  return (
    <section className="panel table-panel">
      <div className="filter-stack">
        <div className="sim-topbar">
          <div className="tab-pills">
            <button type="button" className={tab === 'season' ? 'tab-pill active' : 'tab-pill'} onClick={() => setTab('season')}>
              Season Projections
            </button>
            <button type="button" className={tab === 'cfp' ? 'tab-pill active' : 'tab-pill'} onClick={() => setTab('cfp')}>
              CFP Bracket
            </button>
          </div>

          <div className="sim-actions">
            <div className="tab-pills">
              <button type="button" className={cfpFormat === '12' ? 'tab-pill active' : 'tab-pill'} onClick={() => setCfpFormat('12')}>
                12-Team CFP
              </button>
              <button type="button" className={cfpFormat === '24' ? 'tab-pill active' : 'tab-pill'} onClick={() => setCfpFormat('24')}>
                24-Team (2027)
              </button>
            </div>
            <button type="button" disabled={busy} onClick={() => setSimSeed(s => s + 1)}>
              {busy ? 'Simulating...' : 'Re-Sim 10,000x'}
            </button>
          </div>
        </div>

        {tab === 'season' ? (
          <div className="filter-controls">
            <select value={seasonMode} onChange={e => setSeasonMode(e.target.value as 'full' | 'remaining')}>
              <option value="full">Full Schedule</option>
              <option value="remaining">Remaining Games</option>
            </select>
            <select value={confFilter} onChange={e => setConfFilter(e.target.value)}>
              {conferences.map(c => (
                <option key={c} value={c}>{c === 'ALL' ? 'All Conferences' : c}</option>
              ))}
            </select>
          </div>
        ) : (
          <div className="cfp-seed-grid">
            {Array.from({ length: slotCount }, (_, i) => (
              <label className="cfp-seed-slot" key={i}>
                <span className={i < byeCount ? 'seed-bye' : ''}>
                  #{i + 1}{i < byeCount ? ' BYE' : ''}
                </span>
                <select value={customSeeds[i] ?? ''} onChange={e => updateSeed(i, e.target.value)}>
                  {teams.map(t => (
                    <option key={t.team} value={t.team}>{t.team}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
      </div>

      {tab === 'season' ? (
        <div className="table-shell">
          <table>
            <thead>
              <tr>
                <th className="num">Rk</th>
                <th>Team</th>
                <th className="hide-sm">Conf</th>
                <th className="num">Proj W</th>
                <th className="num hide-sm">Bowl %</th>
                <th className="num hide-sm">Conf %</th>
                <th className="num">Playoff %</th>
              </tr>
            </thead>
            <tbody>
              {filteredSeasonRows.map((r, i) => (
                <tr key={r.team}>
                  <td className="num">{i + 1}</td>
                  <td>
                    <Link className="team-link" href={`/ratings/${encodeURIComponent(r.team)}?season=${season}`}>
                      {r.team}
                    </Link>
                  </td>
                  <td className="hide-sm muted">{r.conference || '—'}</td>
                  <td className="num"><strong>{r.projectedWins.toFixed(1)}</strong></td>
                  <td className="num hide-sm">{r.bowlPct.toFixed(1)}%</td>
                  <td className="num hide-sm">{r.confTitlePct.toFixed(1)}%</td>
                  <td className="num"><strong>{r.playoffPct.toFixed(1)}%</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="table-shell">
          <table>
            <thead>
              <tr>
                <th className="num">Seed</th>
                <th>Team</th>
                {cfpFormat === '24' ? <th className="num">R16 %</th> : null}
                <th className="num">QF %</th>
                <th className="num">SF %</th>
                <th className="num">Final %</th>
                <th className="num">Champ %</th>
              </tr>
            </thead>
            <tbody>
              {cfpRows.map(r => (
                <tr key={`${r.seed}-${r.team}`}>
                  <td className="num">
                    <span className={r.seed <= byeCount ? 'seed-badge bye' : 'seed-badge'}>
                      #{r.seed}
                    </span>
                  </td>
                  <td>
                    <Link className="team-link" href={`/ratings/${encodeURIComponent(r.team)}?season=${season}`}>
                      {r.team}
                    </Link>
                  </td>
                  {cfpFormat === '24' ? <td className="num">{r.r16Pct.toFixed(1)}%</td> : null}
                  <td className="num">{r.qfPct.toFixed(1)}%</td>
                  <td className="num">{r.sfPct.toFixed(1)}%</td>
                  <td className="num">{r.finalPct.toFixed(1)}%</td>
                  <td className="num"><strong>{r.champPct.toFixed(1)}%</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
