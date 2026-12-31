'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';

type PortalRow = {
  id: number;
  season: number;
  player_name: string;
  position: string | null;
  origin_team: string | null;
  destination_team: string | null;
  stars: number | null;
  rating: number | null;
  eligibility: string | null;
  transfer_date: string | null;
  player_rating: number | null;
};

type TeamImpact = {
  team: string;
  conference: string;
  incoming: number;
  outgoing: number;
  inRating: number;
  outRating: number;
  netImpact: number;
  topAdd: string;
  topAddRating: number | null;
};

const POS_FILTERS = ['ALL', 'QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S'] as const;

export function PortalTracker({
  rows,
  fbsTeams,
  confByTeam,
  season
}: {
  rows: PortalRow[];
  fbsTeams: string[];
  confByTeam: Record<string, string>;
  season: number;
}) {
  const [tab, setTab] = useState<'teams' | 'players'>('teams');
  const [search, setSearch] = useState('');
  const [pos, setPos] = useState('ALL');
  const [conf, setConf] = useState('ALL');
  const [limit, setLimit] = useState(100);

  const fbsSet = useMemo(() => new Set(fbsTeams), [fbsTeams]);

  const conferences = useMemo(() => {
    const s = new Set<string>();
    for (const c of Object.values(confByTeam)) if (c) s.add(c);
    return ['ALL', ...[...s].sort()];
  }, [confByTeam]);

  const teamLeaderboard = useMemo(() => {
    const map = new Map<string, TeamImpact>();
    const getOrCreate = (team: string) => {
      let cur = map.get(team);
      if (!cur) {
        cur = {
          team,
          conference: confByTeam[team] ?? '',
          incoming: 0,
          outgoing: 0,
          inRating: 0,
          outRating: 0,
          netImpact: 0,
          topAdd: '—',
          topAddRating: null
        };
        map.set(team, cur);
      }
      return cur;
    };

    for (const p of rows) {
      const val = p.player_rating != null ? Number(p.player_rating) : (p.stars ? 66 + Number(p.stars) * 3 : 72);
      if (p.destination_team && fbsSet.has(p.destination_team)) {
        const t = getOrCreate(p.destination_team);
        t.incoming += 1;
        t.inRating += val;
        if (t.topAddRating === null || val > t.topAddRating) {
          t.topAddRating = val;
          t.topAdd = p.player_name;
        }
      }
      if (p.origin_team && fbsSet.has(p.origin_team)) {
        const t = getOrCreate(p.origin_team);
        t.outgoing += 1;
        t.outRating += val;
      }
    }

    const q = search.trim().toLowerCase();
    return [...map.values()]
      .map(t => ({
        ...t,
        // Value above average replacement (72) keeps net impact grounded
        netImpact: Math.round(((t.inRating - t.incoming * 72) - (t.outRating - t.outgoing * 72)) * 10) / 10
      }))
      .filter(t => {
        if (conf !== 'ALL' && t.conference !== conf) return false;
        if (q && !t.team.toLowerCase().includes(q) && !t.topAdd.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.netImpact - a.netImpact);
  }, [rows, fbsSet, confByTeam, search, conf]);

  const filteredPlayers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(p => {
      if (pos !== 'ALL' && normalizePos(p.position) !== pos) return false;
      if (conf !== 'ALL') {
        const dc = p.destination_team ? confByTeam[p.destination_team] : '';
        const oc = p.origin_team ? confByTeam[p.origin_team] : '';
        if (dc !== conf && oc !== conf) return false;
      }
      if (!q) return true;
      return (
        p.player_name.toLowerCase().includes(q) ||
        String(p.origin_team ?? '').toLowerCase().includes(q) ||
        String(p.destination_team ?? '').toLowerCase().includes(q)
      );
    });
  }, [rows, pos, conf, confByTeam, search]);

  return (
    <section className="panel table-panel">
      <div className="filter-stack">
        <div className="tab-pills">
          <button type="button" className={tab === 'teams' ? 'tab-pill active' : 'tab-pill'} onClick={() => setTab('teams')}>
            Team Impact
          </button>
          <button type="button" className={tab === 'players' ? 'tab-pill active' : 'tab-pill'} onClick={() => setTab('players')}>
            Player Feed ({rows.length.toLocaleString()})
          </button>
        </div>

        <div className="filter-controls">
          <input
            type="search"
            placeholder={tab === 'teams' ? 'Search team...' : 'Search player or school...'}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <select value={conf} onChange={e => setConf(e.target.value)}>
            {conferences.map(c => (
              <option key={c} value={c}>{c === 'ALL' ? 'All Conferences' : c}</option>
            ))}
          </select>
          {tab === 'players' ? (
            <select value={pos} onChange={e => { setPos(e.target.value); setLimit(100); }}>
              {POS_FILTERS.map(p => (
                <option key={p} value={p}>{p === 'ALL' ? 'All Positions' : p}</option>
              ))}
            </select>
          ) : null}
        </div>
      </div>

      {tab === 'teams' ? (
        <div className="table-shell">
          <table>
            <thead>
              <tr>
                <th className="num">Rk</th>
                <th>Team</th>
                <th className="hide-sm">Conf</th>
                <th className="num">In</th>
                <th className="num">Out</th>
                <th className="num">Net Impact</th>
                <th className="hide-sm">Top Addition</th>
              </tr>
            </thead>
            <tbody>
              {teamLeaderboard.map((t, i) => (
                <tr key={t.team}>
                  <td className="num">{i + 1}</td>
                  <td>
                    <Link className="team-link" href={`/ratings/${encodeURIComponent(t.team)}?season=${season}`}>
                      {t.team}
                    </Link>
                  </td>
                  <td className="hide-sm muted">{t.conference || '—'}</td>
                  <td className="num">{t.incoming}</td>
                  <td className="num">{t.outgoing}</td>
                  <td className={`num ${t.netImpact >= 0 ? 'vot-pos' : 'vot-neg'}`}>
                    <strong>{t.netImpact > 0 ? '+' : ''}{t.netImpact.toFixed(1)}</strong>
                  </td>
                  <td className="hide-sm">
                    {t.topAdd}
                    {t.topAddRating != null ? <span className="muted"> ({t.topAddRating.toFixed(1)})</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="table-shell">
            <table>
              <thead>
                <tr>
                  <th>Player</th>
                  <th>Pos</th>
                  <th>Origin</th>
                  <th>Destination</th>
                  <th className="num hide-sm">Stars</th>
                  <th className="num">Rating</th>
                </tr>
              </thead>
              <tbody>
                {filteredPlayers.slice(0, limit).map(p => (
                  <tr key={p.id}>
                    <td><strong>{p.player_name}</strong></td>
                    <td><span className="pos-chip">{normalizePos(p.position) || p.position || '—'}</span></td>
                    <td className="muted">{p.origin_team || '—'}</td>
                    <td>
                      {p.destination_team && fbsSet.has(p.destination_team) ? (
                        <Link className="team-link" href={`/ratings/${encodeURIComponent(p.destination_team)}?season=${season}`}>
                          {p.destination_team}
                        </Link>
                      ) : (
                        <span className="muted">{p.destination_team || 'Uncommitted'}</span>
                      )}
                    </td>
                    <td className="num hide-sm">{p.stars ? `${p.stars}★` : '—'}</td>
                    <td className="num">
                      <strong>{p.player_rating != null ? Number(p.player_rating).toFixed(1) : '—'}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredPlayers.length > limit ? (
            <div className="load-more-row">
              <button type="button" className="btn-secondary" onClick={() => setLimit(l => l + 100)}>
                Show more ({filteredPlayers.length - limit} remaining)
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function normalizePos(raw: unknown): string {
  const p = String(raw ?? '').toUpperCase().trim();
  if (p === 'QB') return 'QB';
  if (['RB', 'HB', 'FB'].includes(p)) return 'RB';
  if (p === 'WR') return 'WR';
  if (p === 'TE') return 'TE';
  if (['OL', 'OT', 'IOL', 'OG', 'C'].includes(p)) return 'OL';
  if (['DL', 'EDGE', 'DE', 'DT', 'NT'].includes(p)) return 'DL';
  if (['LB', 'ILB', 'OLB'].includes(p)) return 'LB';
  if (p === 'CB') return 'CB';
  if (['S', 'SAF'].includes(p)) return 'S';
  return p;
}
