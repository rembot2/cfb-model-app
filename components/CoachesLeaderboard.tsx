'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';

type CoachRow = {
  season: number;
  team: string;
  conference: string;
  hc_name: string;
  oc_names: string[] | null;
  dc_names: string[] | null;
  hc_off_vot: number;
  hc_def_vot: number;
  hc_net_vot: number;
  oc_off_vot: number;
  dc_def_vot: number;
  games_used: number;
};

type Tab = 'hc' | 'oc' | 'dc';

export function CoachesLeaderboard({ rows, season }: { rows: CoachRow[]; season: number }) {
  const [tab, setTab] = useState<Tab>('hc');
  const [conf, setConf] = useState('ALL');
  const [search, setSearch] = useState('');

  const conferences = useMemo(() => {
    const s = new Set<string>();
    for (const r of rows) if (r.conference) s.add(r.conference);
    return ['ALL', ...[...s].sort()];
  }, [rows]);

  const displayed = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mapped = rows.map(r => {
      const ocList = Array.isArray(r.oc_names) ? r.oc_names.filter(Boolean) : [];
      const dcList = Array.isArray(r.dc_names) ? r.dc_names.filter(Boolean) : [];
      const coachName =
        tab === 'hc'
          ? r.hc_name
          : tab === 'oc'
            ? (ocList.length ? ocList.join(' / ') : `${r.hc_name} (HC)`)
            : (dcList.length ? dcList.join(' / ') : `${r.hc_name} (HC)`);
      const primary =
        tab === 'hc'
          ? Number(r.hc_net_vot ?? 0)
          : tab === 'oc'
            ? Number(r.oc_off_vot ?? 0)
            : Number(r.dc_def_vot ?? 0);
      return {
        ...r,
        coachName,
        primary,
        offVal: Number(r.hc_off_vot ?? 0),
        defVal: Number(r.hc_def_vot ?? 0)
      };
    });

    return mapped
      .filter(r => {
        if (conf !== 'ALL' && r.conference !== conf) return false;
        if (!q) return true;
        return r.coachName.toLowerCase().includes(q) || r.team.toLowerCase().includes(q);
      })
      .sort((a, b) => b.primary - a.primary);
  }, [rows, tab, conf, search]);

  return (
    <section className="panel table-panel">
      <div className="filter-stack">
        <div className="tab-pills">
          <button type="button" className={tab === 'hc' ? 'tab-pill active' : 'tab-pill'} onClick={() => setTab('hc')}>
            Head Coaches
          </button>
          <button type="button" className={tab === 'oc' ? 'tab-pill active' : 'tab-pill'} onClick={() => setTab('oc')}>
            Offensive Coordinators
          </button>
          <button type="button" className={tab === 'dc' ? 'tab-pill active' : 'tab-pill'} onClick={() => setTab('dc')}>
            Defensive Coordinators
          </button>
        </div>

        <div className="filter-controls">
          <input
            type="search"
            placeholder="Search coach or team..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <select value={conf} onChange={e => setConf(e.target.value)}>
            {conferences.map(c => (
              <option key={c} value={c}>{c === 'ALL' ? 'All Conferences' : c}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="table-shell">
        <table>
          <thead>
            <tr>
              <th className="num">Rk</th>
              <th>Coach</th>
              <th>Team</th>
              <th className="hide-sm">Conf</th>
              <th className="num">
                {tab === 'hc' ? 'Net VOT' : tab === 'oc' ? 'Off VOT' : 'Def VOT'}
              </th>
              {tab === 'hc' ? (
                <>
                  <th className="num hide-sm">Off</th>
                  <th className="num hide-sm">Def</th>
                </>
              ) : null}
              <th className="num">Games</th>
            </tr>
          </thead>
          <tbody>
            {displayed.map((r, i) => (
              <tr key={`${tab}-${r.team}-${i}`}>
                <td className="num">{i + 1}</td>
                <td><strong>{r.coachName}</strong></td>
                <td>
                  <Link className="team-link" href={`/ratings/${encodeURIComponent(r.team)}?season=${season}`}>
                    {r.team}
                  </Link>
                </td>
                <td className="hide-sm muted">{r.conference || '—'}</td>
                <td className={`num ${r.primary >= 0 ? 'vot-pos' : 'vot-neg'}`}>
                  <strong>{signed(r.primary)}</strong>
                </td>
                {tab === 'hc' ? (
                  <>
                    <td className={`num hide-sm ${r.offVal >= 0 ? 'vot-pos' : 'vot-neg'}`}>{signed(r.offVal)}</td>
                    <td className={`num hide-sm ${r.defVal >= 0 ? 'vot-pos' : 'vot-neg'}`}>{signed(r.defVal)}</td>
                  </>
                ) : null}
                <td className="num muted">{Number(r.games_used ?? 0).toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function signed(v: number) {
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
}
