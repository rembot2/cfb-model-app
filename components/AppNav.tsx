'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';

const NAV_LINKS = [
  { label: 'Home', href: '/' },
  { label: 'Ratings', href: '/ratings' },
  { label: 'Predict', href: '/predict' },
  { label: 'Players', href: '/players' },
  { label: 'Coaches', href: '/coaches' },
  { label: 'Portal', href: '/portal' },
  { label: 'Simulator', href: '/simulator' },
  { label: 'Backtest', href: '/backtest' }
] as const;

export function AppNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  const isActive = (href: string) => {
    if (href === '/') return pathname === '/';
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  return (
    <header className="topnav">
      <div className="topnav-inner">
        <Link className="topnav-brand" href="/" onClick={() => setOpen(false)}>
          <span className="topnav-mark">
            <img src="/brand/pd-logo.png" alt="Phillips-David Model" />
          </span>
          <span className="topnav-title">Phillips-David</span>
        </Link>

        <nav className="topnav-links" aria-label="Main navigation">
          {NAV_LINKS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={isActive(item.href) ? 'topnav-link active' : 'topnav-link'}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <button
          type="button"
          className="topnav-toggle"
          aria-expanded={open}
          aria-label={open ? 'Close navigation menu' : 'Open navigation menu'}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Close' : 'Menu'}
        </button>
      </div>

      {open ? (
        <nav className="topnav-mobile" aria-label="Mobile navigation">
          {NAV_LINKS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={isActive(item.href) ? 'topnav-mobile-link active' : 'topnav-mobile-link'}
              onClick={() => setOpen(false)}
            >
              {item.label}
            </Link>
          ))}
          <Link
            href="/about"
            className={isActive('/about') ? 'topnav-mobile-link active' : 'topnav-mobile-link'}
            onClick={() => setOpen(false)}
          >
            About
          </Link>
        </nav>
      ) : null}
    </header>
  );
}
