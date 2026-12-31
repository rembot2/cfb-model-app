import { Table } from '@/components/Table';
import { SeasonSelect } from '@/components/SeasonSelect';
import { fetchRatingsSeason } from '@/lib/db/queries';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function RatingsPage({ searchParams }: { searchParams?: { season?: string } }) {
  const requestedSeason = Number(searchParams?.season);
  const { rows, seasons, season, votByTeam, confByTeam } = await fetchRatingsSeason(
    Number.isFinite(requestedSeason) ? requestedSeason : undefined
  );

  return (
    <>
      <header className="page-hero compact-hero">
        <div>
          <h2>Power Ratings</h2>
          <p className="page-subtitle">{season ?? ''} FBS standings · {rows.length} teams.</p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={seasons} selected={season} />
        </div>
      </header>

      <section className="panel table-panel national-board-panel">
        <Table
          rows={rows}
          columns={[
            { label: 'Rk', className: 'num', render: (_row, index) => String(index + 1) },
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
            { label: 'Conf', className: 'hide-sm', render: row => confByTeam[String(row.team ?? '')] || '—' },
            { label: 'Comp', className: 'num', render: row => <strong>{fmt(row.composite)}</strong> },
            { label: 'Off', className: 'num', render: row => fmt(row.off_rating) },
            { label: 'Def', className: 'num', render: row => fmt(row.def_rating) },
            {
              label: 'Coach',
              className: 'num hide-sm',
              render: row => {
                const vot = votByTeam[String(row.team ?? '')];
                return vot ? (
                  <span className={Number(vot.hc_net_vot) >= 0 ? 'vot-pos' : 'vot-neg'}>
                    {fmtSigned(vot.hc_net_vot)}
                  </span>
                ) : '—';
              }
            }
          ]}
        />
      </section>
    </>
  );
}

function fmt(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2).replace(/\.00$/, '') : '';
}

function fmtSigned(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
}
