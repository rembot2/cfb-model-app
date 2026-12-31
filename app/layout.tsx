import './globals.css';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AppNav } from '@/components/AppNav';

export const metadata = {
  title: 'Phillips-David Model',
  description: 'Independent college football ratings, depth charts, matchup projections, and season simulations.'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="app-shell">
          <AppNav />
          <main className="main">
            <div className="main-glow" />
            <div className="main-inner">{children}</div>
          </main>
          <footer className="app-footer">
            <div className="app-footer-inner">
              <span>Phillips-David Model</span>
              <div className="app-footer-links">
                <Link href="/backtest-results">Game Log</Link>
                <Link href="/about">About &amp; Methodology</Link>
              </div>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
