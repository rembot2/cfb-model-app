'use client';

import type { WaterfallBucket } from '@/lib/model/waterfall';

export function MatchupWaterfall({
  buckets,
  homeTeam,
  awayTeam,
  totalMargin
}: {
  buckets: WaterfallBucket[];
  homeTeam: string;
  awayTeam: string;
  totalMargin: number;
}) {
  const maxAbs = Math.max(
    1,
    ...buckets.map((b) => Math.abs(b.contribution))
  );

  return (
    <div className="panel waterfall-panel">
      <div className="panel-header">
        <div>
          <h3>Matchup Breakdown</h3>
          <p className="waterfall-sub">
            {awayTeam} (left) vs {homeTeam} (right)
          </p>
        </div>
        <span className="waterfall-total">
          {totalMargin >= 0 ? homeTeam : awayTeam} by {Math.abs(totalMargin).toFixed(1)}
        </span>
      </div>

      <div className="waterfall-list">
        {buckets.map((b) => {
          const isHome = b.contribution >= 0;
          const pct = Math.min(100, (Math.abs(b.contribution) / maxAbs) * 100);
          return (
            <div className="waterfall-row" key={b.key}>
              <div className="waterfall-label">{b.label}</div>
              <div className="waterfall-track" aria-hidden="true">
                <div className="waterfall-half left">
                  {!isHome ? (
                    <div className="waterfall-bar away" style={{ width: `${pct}%` }} />
                  ) : null}
                </div>
                <div className="waterfall-center" />
                <div className="waterfall-half right">
                  {isHome ? (
                    <div className="waterfall-bar home" style={{ width: `${pct}%` }} />
                  ) : null}
                </div>
              </div>
              <div className={`waterfall-val ${isHome ? 'home' : 'away'}`}>
                {b.contribution > 0 ? '+' : ''}
                {b.contribution.toFixed(2)}
              </div>
            </div>
          );
        })}
      </div>

      <div className="waterfall-axis">
        <span>← Favors {awayTeam}</span>
        <span>0</span>
        <span>Favors {homeTeam} →</span>
      </div>
    </div>
  );
}
