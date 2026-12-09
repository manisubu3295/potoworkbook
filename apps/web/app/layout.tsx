import type { Metadata, Viewport } from 'next';
import { Noto_Sans, Noto_Sans_Tamil } from 'next/font/google';
import { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

const sans = Noto_Sans({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });
const tamil = Noto_Sans_Tamil({ subsets: ['tamil'], variable: '--font-tamil', display: 'swap' });

export const metadata: Metadata = {
  title: 'PO Workbook',
  description: 'Purchase orders, work orders and item register from vendor bills',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icons/icon.svg', apple: '/icons/icon-192.png' },
  appleWebApp: { capable: true, title: 'PO Workbook', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  themeColor: '#14264a',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${tamil.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
