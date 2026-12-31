'use client';

import { useMemo, useState } from 'react';
import { ENGINE_DEPTH_WEIGHTS, STARTER_SLOTS, type EnginePositionGroup } from '@/lib/model/player-engine';

export type DepthPlayer = {
  player_name: string;
  position: string;
  sub_position?: string | null;
  rating: number;
  preseason_rating?: number | null;
  class_year: number | null;
  weighted_vol: number | null;
  is_transfer: boolean;
  prev_team: string | null;
  depth_rank: number;
  is_starter: boolean;
  est_snaps_pg?: number | null;
  games_played?: number | null;
  injury_limited?: boolean;
};

export type SandboxCandidate = {
  player_name: string;
  position: string;
  team: string;
  rating: number;
  class_year: number | null;
  is_portal: boolean;
};

const OFFENSE_GROUPS: EnginePositionGroup[] = ['QB', 'RB', 'WR', 'TE', 'OL'];
const DEFENSE_GROUPS: EnginePositionGroup[] = ['DL', 'LB', 'CB', 'S'];

const GROUP_LABELS: Record<EnginePositionGroup, string> = {
  QB: 'Quarterbacks',
  RB: 'Running Backs',
  WR: 'Wide Receivers',
  TE: 'Tight Ends',
  OL: 'Offensive Line',
  DL: 'Defensive Line',
  LB: 'Linebackers',
  CB: 'Cornerbacks',
  S: 'Safeties'
};

// Composite impact weights mirroring unit rollups in player-engine.ts
const COMPOSITE_UNIT_SHARE: Record<EnginePositionGroup, number> = {
  QB: 0.16,
  RB: 0.10,
  WR: 0.10,
  TE: 0.04,
  OL: 0.16,
  DL: 0.18,
  LB: 0.10,
  CB: 0.10,
  S: 0.06
};

export function TeamDepthChartSandbox({
  team,
  season,
  baseComposite,
  groupRatings,
  roster,
  sandboxPool
}: {
  team: string;
  season: number;
  baseComposite: number;
  groupRatings: Record<EnginePositionGroup, number>;
  roster: DepthPlayer[];
  sandboxPool: SandboxCandidate[];
}) {
  const [activeTab, setActiveTab] = useState<'offense' | 'defense' | 'sandbox'>('offense');
  const [removedKeys, setRemovedKeys] = useState<Set<string>>(() => new Set());
  const [swappedQb, setSwappedQb] = useState(false);
  const [addedPlayers, setAddedPlayers] = useState<Array<{ key: string; name: string; position: EnginePositionGroup; rating: number; fromTeam: string }>>([]);
  const [search, setSearch] = useState('');
  const [posFilter, setPosFilter] = useState<'ALL' | EnginePositionGroup>('ALL');

  const rosterByPos = useMemo(() => {
    const map: Record<EnginePositionGroup, DepthPlayer[]> = {
      QB: [], RB: [], WR: [], TE: [], OL: [], DL: [], LB: [], CB: [], S: []
    };
    for (const p of roster) {
      const pos = normalizePos(p.position);
      if (pos && map[pos]) map[pos].push(p);
    }
    for (const pos of Object.keys(map) as EnginePositionGroup[]) {
      map[pos].sort((a, b) => (a.depth_rank ?? 99) - (b.depth_rank ?? 99) || b.rating - a.rating);
    }
    return map;
  }, [roster]);

  const sandboxMath = useMemo(() => {
    const weightedAvg = (pos: EnginePositionGroup, ratings: number[]) => {
      const w = ENGINE_DEPTH_WEIGHTS[pos];
      if (!ratings.length) return 65;
      let sum = 0;
      let sw = 0;
      for (let i = 0; i < Math.min(ratings.length, w.length); i++) {
        sum += ratings[i] * w[i];
        sw += w[i];
      }
      return sw > 0 ? sum / sw : 65;
    };

    const groupDeltas: Record<EnginePositionGroup, number> = {
      QB: 0, RB: 0, WR: 0, TE: 0, OL: 0, DL: 0, LB: 0, CB: 0, S: 0
    };
    let compositeDelta = 0;

    for (const pos of [...OFFENSE_GROUPS, ...DEFENSE_GROUPS]) {
      const origList = rosterByPos[pos];
      const baseW = weightedAvg(pos, origList.map(p => Number(p.rating ?? 75)));

      let simList = origList
        .filter(p => !removedKeys.has(playerKey(pos, p.player_name)))
        .map(p => ({ name: p.player_name, rating: Number(p.rating ?? 75) }));

      if (pos === 'QB' && swappedQb && simList.length >= 2) {
        const tmp = simList[0];
        simList[0] = simList[1];
        simList[1] = tmp;
      }

      const adds = addedPlayers.filter(a => a.position === pos).map(a => ({ name: a.name, rating: a.rating }));
      if (adds.length) {
        simList = [...simList, ...adds].sort((a, b) => b.rating - a.rating);
      }

      const simW = weightedAvg(pos, simList.map(p => p.rating));
      const d = Math.round((simW - baseW) * 100) / 100;
      groupDeltas[pos] = d;
      compositeDelta += d * COMPOSITE_UNIT_SHARE[pos];
    }

    return {
      groupDeltas,
      compositeDelta: Math.round(compositeDelta * 100) / 100,
      newComposite: Math.round((baseComposite + compositeDelta) * 100) / 100
    };
  }, [rosterByPos, removedKeys, swappedQb, addedPlayers, baseComposite]);

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sandboxPool
      .filter(c => {
        const np = normalizePos(c.position);
        if (!np) return false;
        if (posFilter !== 'ALL' && np !== posFilter) return false;
        if (c.team.toLowerCase() === team.toLowerCase()) return false;
        if (!q) return true;
        return c.player_name.toLowerCase().includes(q) || c.team.toLowerCase().includes(q);
      })
      .slice(0, 12);
  }, [sandboxPool, search, posFilter, team]);

  function toggleRemove(pos: EnginePositionGroup, name: string) {
    const k = playerKey(pos, name);
    setRemovedKeys(prev => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  function addCandidate(c: SandboxCandidate) {
    const pos = normalizePos(c.position);
    if (!pos) return;
    const key = `${pos}|${c.player_name}|${c.team}`;
    setAddedPlayers(prev => (prev.some(p => p.key === key) ? prev : [...prev, {
      key,
      name: c.player_name,
      position: pos,
      rating: c.rating,
      fromTeam: c.team
    }]));
  }

  function resetSandbox() {
    setRemovedKeys(new Set());
    setSwappedQb(false);
    setAddedPlayers([]);
  }

  const hasChanges = removedKeys.size > 0 || swappedQb || addedPlayers.length > 0;
  const activeGroups = activeTab === 'offense' ? OFFENSE_GROUPS : DEFENSE_GROUPS;

  return (
    <section className="panel depth-panel">
      <div className="depth-toolbar">
        <div className="tab-pills" role="tablist" aria-label="Depth chart sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'offense'}
            className={activeTab === 'offense' ? 'tab-pill active' : 'tab-pill'}
            onClick={() => setActiveTab('offense')}
          >
            Offense Depth Chart
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'defense'}
            className={activeTab === 'defense' ? 'tab-pill active' : 'tab-pill'}
            onClick={() => setActiveTab('defense')}
          >
            Defense Depth Chart
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sandbox'}
            className={activeTab === 'sandbox' ? 'tab-pill active' : 'tab-pill'}
            onClick={() => setActiveTab('sandbox')}
          >
            What-If Sandbox{hasChanges ? ` (${removedKeys.size + addedPlayers.length + (swappedQb ? 1 : 0)})` : ''}
          </button>
        </div>

        <span className="muted depth-meta">{season} · {roster.length} rated players</span>
      </div>

      {activeTab !== 'sandbox' ? (
        <div className="depth-groups-grid">
          {activeGroups.map(pos => {
            const players = rosterByPos[pos];
            const groupVal = Number(groupRatings[pos] ?? 75);
            const delta = sandboxMath.groupDeltas[pos];
            return (
              <article className="depth-group-card" key={pos}>
                <header className="depth-group-head">
                  <div>
                    <span className="depth-pos-code">{pos}</span>
                    <h4>{GROUP_LABELS[pos]}</h4>
                  </div>
                  <div className="depth-group-score">
                    <strong>{fmt(groupVal)}</strong>
                    {Math.abs(delta) >= 0.01 ? (
                      <span className={delta >= 0 ? 'delta-pos' : 'delta-neg'}>
                        {delta > 0 ? '+' : ''}{delta.toFixed(1)}
                      </span>
                    ) : null}
                  </div>
                </header>
                <div className="depth-group-meter">
                  <div style={{ width: `${clampPct(groupVal)}%` }} />
                </div>

                <div className="depth-player-rows">
                  {players.length ? players.map(p => {
                    const isStarter = p.is_starter || p.depth_rank <= STARTER_SLOTS[pos];
                    return (
                      <div className="depth-player-row" key={`${pos}-${p.player_name}-${p.depth_rank}`}>
                        <div className="depth-player-left">
                          <span className={`depth-rank-badge ${isStarter ? 'starter' : ''}`}>
                            #{p.depth_rank}
                          </span>
                          <div className="depth-player-info">
                            <span className="depth-player-name">
                              {isStarter ? <i className="starter-dot" title="Projected Starter" /> : null}
                              {p.player_name}
                              {p.sub_position ? <em className="subpos-tag">{p.sub_position}</em> : null}
                              {p.injury_limited ? <em className="ltd-gp-tag" title="Limited games played">Ltd GP</em> : null}
                            </span>
                            <span className="depth-player-sub">
                              {classLabel(p.class_year)}
                              {p.games_played != null && p.games_played > 0 ? (
                                <span className="depth-metric-chip">
                                  {p.games_played}G{p.est_snaps_pg != null && p.est_snaps_pg > 0 ? ` · ${p.est_snaps_pg.toFixed(1)}/G` : ''}
                                </span>
                              ) : null}
                              {p.is_transfer ? (
                                <em className="v2-tr-tag">
                                  TR{p.prev_team ? ` · ${p.prev_team}` : ''}
                                </em>
                              ) : null}
                            </span>
                          </div>
                        </div>
                        <div className="depth-player-right">
                          <strong>{fmt(p.rating)}</strong>
                          <div className="player-rating-bar">
                            <div style={{ width: `${clampPct(Number(p.rating))}%` }} />
                          </div>
                        </div>
                      </div>
                    );
                  }) : (
                    <div className="depth-empty">No depth-chart rows cached for {season}.</div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="sandbox-layout">
          <div className="sandbox-summary-bar">
            <div>
              <span className="muted">Simulated Composite</span>
              <div className="sandbox-comp-line">
                <strong>{sandboxMath.newComposite.toFixed(2)}</strong>
                <span className={sandboxMath.compositeDelta >= 0 ? 'delta-pos' : 'delta-neg'}>
                  {sandboxMath.compositeDelta >= 0 ? '+' : ''}{sandboxMath.compositeDelta.toFixed(2)} vs {baseComposite.toFixed(2)}
                </span>
              </div>
            </div>
            <div className="sandbox-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={rosterByPos.QB.length < 2}
                onClick={() => setSwappedQb(v => !v)}
              >
                {swappedQb ? 'Restore QB1' : 'Swap QB1 ↔ QB2'}
              </button>
              <button type="button" className="btn-secondary" disabled={!hasChanges} onClick={resetSandbox}>
                Reset
              </button>
            </div>
          </div>

          <div className="sandbox-deltas-strip">
            {([...OFFENSE_GROUPS, ...DEFENSE_GROUPS] as EnginePositionGroup[]).map(pos => {
              const d = sandboxMath.groupDeltas[pos];
              const live = Number(groupRatings[pos] ?? 75) + d;
              return (
                <div className={`sandbox-unit-chip ${Math.abs(d) >= 0.01 ? (d > 0 ? 'up' : 'down') : ''}`} key={pos}>
                  <span>{pos}</span>
                  <strong>{live.toFixed(1)}</strong>
                  {Math.abs(d) >= 0.01 ? <small>{d > 0 ? '+' : ''}{d.toFixed(1)}</small> : null}
                </div>
              );
            })}
          </div>

          <div className="sandbox-columns">
            <div className="sandbox-card">
              <h4>Toggle Current Roster</h4>
              <div className="sandbox-roster-list">
                {([...OFFENSE_GROUPS, ...DEFENSE_GROUPS] as EnginePositionGroup[]).map(pos => {
                  const list = rosterByPos[pos].slice(0, 4);
                  if (!list.length) return null;
                  return (
                    <div key={pos} className="sandbox-pos-block">
                      <div className="sandbox-pos-title">{pos}</div>
                      {list.map(p => {
                        const out = removedKeys.has(playerKey(pos, p.player_name));
                        return (
                          <button
                            type="button"
                            key={playerKey(pos, p.player_name)}
                            className={`sandbox-player-toggle ${out ? 'out' : ''}`}
                            onClick={() => toggleRemove(pos, p.player_name)}
                          >
                            <span>#{p.depth_rank} {p.player_name}</span>
                            <strong>{out ? 'OUT' : fmt(p.rating)}</strong>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="sandbox-card">
              <h4>Add Transfer / Player</h4>
              <div className="sandbox-search-row">
                <input
                  type="search"
                  placeholder="Search portal or top players..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
                <select value={posFilter} onChange={e => setPosFilter(e.target.value as 'ALL' | EnginePositionGroup)}>
                  <option value="ALL">All Pos</option>
                  {([...OFFENSE_GROUPS, ...DEFENSE_GROUPS] as EnginePositionGroup[]).map(pos => (
                    <option key={pos} value={pos}>{pos}</option>
                  ))}
                </select>
              </div>

              {addedPlayers.length ? (
                <div className="sandbox-added-list">
                  {addedPlayers.map(a => (
                    <div className="sandbox-added-pill" key={a.key}>
                      <span>{a.position} · {a.name} ({a.rating.toFixed(1)})</span>
                      <button type="button" onClick={() => setAddedPlayers(prev => prev.filter(p => p.key !== a.key))}>×</button>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="sandbox-candidate-list">
                {filteredCandidates.map(c => (
                  <div className="sandbox-candidate-row" key={`${c.player_name}-${c.team}-${c.position}`}>
                    <div>
                      <strong>{c.player_name}</strong>
                      <small className="muted">
                        {normalizePos(c.position)} · {c.team}{c.is_portal ? ' · Portal' : ''}
                      </small>
                    </div>
                    <div className="sandbox-candidate-right">
                      <strong>{c.rating.toFixed(1)}</strong>
                      <button type="button" className="btn-add" onClick={() => addCandidate(c)}>Add</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function playerKey(pos: string, name: string) {
  return `${pos}|${name}`;
}

function fmt(v: number) {
  return Number.isFinite(v) ? v.toFixed(1) : '-';
}

function clampPct(v: number) {
  return Math.max(8, Math.min(100, ((v - 45) / 55) * 100));
}

function classLabel(yr: number | null) {
  if (yr === 1) return 'FR';
  if (yr === 2) return 'SO';
  if (yr === 3) return 'JR';
  if (yr === 4) return 'SR';
  if (yr != null && yr >= 5) return 'GR';
  return '—';
}

function normalizePos(raw: unknown): EnginePositionGroup | null {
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
  return null;
}
