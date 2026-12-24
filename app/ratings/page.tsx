import { Table } from '@/components/Table';
import { SeasonSelect } from '@/components/SeasonSelect';
import { fetchRatingsSeason } from '@/lib/db/queries';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function RatingsPage({ searchParams }: { searchParams?: { season?: string } }) {
  const requestedSeason = Number(searchParams?.season);
  const { rows, seasons, season, votByTeam } = await fetchRatingsSeason(
    Number.isFinite(requestedSeason) ? requestedSeason : undefined
  );

  return (
    <>
      <header className="page-hero">
        <div>
          <div className="eyebrow">Power Ratings · v2 Zero-On3</div>
          <h2>{season ?? ''} team rating board</h2>
          <p className="page-subtitle">
            Weighted Ridge efficiency, custom 9-position unit priors, and point-in-time HC/OC/DC Value Over Talent. Open any team for full room grades and custom player depth charts.
          </p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={seasons} selected={season} />
        </div>
      </header>

      <section className="page-summary-grid">
        <SummaryTile label="Teams Loaded" value={String(rows.length)} detail={season ? `${season} FBS season` : 'No season selected'} />
        <SummaryTile label="No. 1 Team" value={String(rows[0]?.team ?? '-')} detail={`Composite ${fmt(rows[0]?.composite) || '-'}`} />
        <SummaryTile label="Top Offense" value={leader(rows, 'off_rating')} detail="Ridge + unit offense" />
        <SummaryTile label="Top Defense" value={leader(rows, 'def_rating')} detail="Ridge + unit defense" />
      </section>

      <section className="panel table-panel national-board-panel">
        <div className="panel-header">
          <div>
            <h3>National Board</h3>
            <p className="page-subtitle">Click a team to inspect its 9-position room grades, coaching VOT, and top players.</p>
          </div>
          <span className="v2-badge-pill">Zero-On3 Engine</span>
        </div>
        <Table
          rows={rows}
          columns={[
            { label: 'Rank', className: 'num', render: (_row, index) => String(index + 1) },
            {
              label: 'Team',
              render: row => {
                const team = String(row.team ?? '');
                return (
                  <Link className="team-link" href={`/ratings/${encodeURIComponent(team)}?season=${season ?? ''}`}>
                    {team}
                  </Link>
                );
              }
            },
            { label: 'Comp', className: 'num', render: row => fmt(row.composite) },
            { label: 'Off', className: 'num', render: row => fmt(row.off_rating) },
            { label: 'Def', className: 'num', render: row => fmt(row.def_rating) },
            {
              label: 'Coach VOT',
              className: 'num hide-sm',
              render: row => {
                const vot = votByTeam[String(row.team ?? '')];
                return vot ? fmtSigned(vot.hc_net_vot) : '-';
              }
            }
          ]}
        />
      </section>
    </>
  );
}

function SummaryTile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <article className="summary-tile">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function fmt(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2).replace(/\.00$/, '') : '';
}

function fmtSigned(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
}

function leader(rows: Record<string, unknown>[], key: string) {
  const row = rows.slice().sort((a, b) => Number(b[key] || 0) - Number(a[key] || 0))[0];
  return row ? String(row.team ?? '-') : '-';
}
