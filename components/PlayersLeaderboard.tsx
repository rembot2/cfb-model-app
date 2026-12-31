'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';

type PlayerRow = {
  season: number;
  team: string;
  player_name: string;
  position: string;
  sub_position?: string | null;
  class_year: number | null;
  rating: number;
  preseason_rating?: number | null;
  weighted_vol: number | null;
  is_transfer: boolean;
  prev_team: string | null;
  depth_rank: number;
  is_starter: boolean;
  conference: string | null;
  est_snaps_pg?: number | null;
  games_played?: number | null;
  injury_limited?: boolean;
};

const POSITIONS = ['ALL', 'QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S'] as const;

type SortKey = 'rating' | 'player_name' | 'team' | 'depth_rank';

export function PlayersLeaderboard({ rows, season }: { rows: PlayerRow[]; season: number }) {
  const [pos, setPos] = useState<string>('ALL');
  const [conf, setConf] = useState<string>('ALL');
  const [classYr, setClassYr] = useState<string>('ALL');
  const [startersOnly, setStartersOnly] = useState(false);
  const [transfersOnly, setTransfersOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('rating');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [limit, setLimit] = useState(100);

  const conferences = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.conference) set.add(r.conference);
    return ['ALL', ...[...set].sort()];
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter(r => {
      if (pos !== 'ALL' && r.position !== pos) return false;
      if (conf !== 'ALL' && (r.conference ?? '') !== conf) return false;
      if (classYr !== 'ALL') {
        const yr = Number(r.class_year ?? 0);
        if (classYr === '5' ? yr < 5 : yr !== Number(classYr)) return false;
      }
      if (startersOnly && !r.is_starter) return false;
      if (transfersOnly && !r.is_transfer) return false;
      if (q && !r.player_name.toLowerCase().includes(q) && !r.team.toLowerCase().includes(q)) return false;
      return true;
    });

    list.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'rating') cmp = Number(a.rating) - Number(b.rating);
      else if (sortKey === 'depth_rank') cmp = Number(a.depth_rank) - Number(b.depth_rank);
      else cmp = String(a[sortKey] ?? '').localeCompare(String(b[sortKey] ?? ''));
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [rows, pos, conf, classYr, startersOnly, transfersOnly, search, sortKey, sortDir]);

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'rating' ? 'desc' : 'asc');
    }
  }

  return (
    <section className="panel table-panel">
      <div className="filter-stack">
        <div className="tab-pills scroll-x">
          {POSITIONS.map(p => (
            <button
              type="button"
              key={p}
              className={pos === p ? 'tab-pill active' : 'tab-pill'}
              onClick={() => { setPos(p); setLimit(100); }}
            >
              {p === 'ALL' ? 'All' : p}
            </button>
          ))}
        </div>

        <div className="filter-controls">
          <input
            type="search"
            placeholder="Search player or team..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <select value={conf} onChange={e => setConf(e.target.value)}>
            {conferences.map(c => (
              <option key={c} value={c}>{c === 'ALL' ? 'All Conferences' : c}</option>
            ))}
          </select>
          <select value={classYr} onChange={e => setClassYr(e.target.value)}>
            <option value="ALL">All Classes</option>
            <option value="1">FR</option>
            <option value="2">SO</option>
            <option value="3">JR</option>
            <option value="4">SR</option>
            <option value="5">GR</option>
          </select>
          <label className="check-pill">
            <input type="checkbox" checked={startersOnly} onChange={e => setStartersOnly(e.target.checked)} />
            Starters
          </label>
          <label className="check-pill">
            <input type="checkbox" checked={transfersOnly} onChange={e => setTransfersOnly(e.target.checked)} />
            Transfers
          </label>
        </div>
        <div className="muted filter-count">{filtered.length.toLocaleString()} players</div>
      </div>

      <div className="table-shell">
        <table>
          <thead>
            <tr>
              <th className="num">Rk</th>
              <th className="sortable" onClick={() => toggleSort('player_name')}>Player</th>
              <th>Pos</th>
              <th className="sortable" onClick={() => toggleSort('team')}>Team</th>
              <th className="hide-sm">Conf</th>
              <th>Cls</th>
              <th className="num sortable" onClick={() => toggleSort('depth_rank')}>Depth</th>
              <th className="num hide-sm">GP</th>
              <th className="num hide-sm">Sn/G</th>
              <th className="num hide-sm">Pre</th>
              <th className="num sortable" onClick={() => toggleSort('rating')}>Rating</th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, limit).map((r, i) => (
              <tr key={`${r.team}-${r.position}-${r.player_name}-${i}`}>
                <td className="num">{i + 1}</td>
                <td>
                  <strong>{r.player_name}</strong>
                  {r.injury_limited ? <em className="ltd-gp-tag" title="Limited games played">Ltd GP</em> : null}
                  {r.is_transfer ? <em className="v2-tr-tag" title={r.prev_team ? `From ${r.prev_team}` : 'Transfer'}>TR</em> : null}
                </td>
                <td>
                  <span className="pos-chip">{r.position}</span>
                  {r.sub_position ? <em className="subpos-tag">{r.sub_position}</em> : null}
                </td>
                <td>
                  <Link className="team-link" href={`/ratings/${encodeURIComponent(r.team)}?season=${season}`}>
                    {r.team}
                  </Link>
                </td>
                <td className="hide-sm muted">{r.conference || '—'}</td>
                <td>{classLabel(r.class_year)}</td>
                <td className="num">#{r.depth_rank}{r.is_starter ? '*' : ''}</td>
                <td className="num hide-sm muted">{r.games_played != null && r.games_played > 0 ? r.games_played : '—'}</td>
                <td className="num hide-sm muted">{r.est_snaps_pg != null && r.est_snaps_pg > 0 ? r.est_snaps_pg.toFixed(1) : '—'}</td>
                <td className="num hide-sm muted">{r.preseason_rating != null ? r.preseason_rating.toFixed(1) : '—'}</td>
                <td className="num"><strong>{Number(r.rating).toFixed(1)}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {filtered.length > limit ? (
        <div className="load-more-row">
          <button type="button" className="btn-secondary" onClick={() => setLimit(l => l + 100)}>
            Show more ({filtered.length - limit} remaining)
          </button>
        </div>
      ) : null}
    </section>
  );
}

function classLabel(yr: number | null) {
  if (yr === 1) return 'FR';
  if (yr === 2) return 'SO';
  if (yr === 3) return 'JR';
  if (yr === 4) return 'SR';
  if (yr != null && yr >= 5) return 'GR';
  return '—';
}
