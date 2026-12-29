import type { Metadata } from 'next';
import './globals.css';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: 'Contas a Dois',
  icons: { icon: { url: '/favicon.svg', type: 'image/svg+xml' } },
  description: 'Calculadora local de despesas para duas pessoas.',
  openGraph: {
    title: 'Contas a Dois',
    description: 'Calculadora local de despesas para duas pessoas.',
    images: [{ url: '/og.png', width: 1200, height: 630, alt: 'Contas a Dois' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Contas a Dois',
    description: 'Calculadora local de despesas para duas pessoas.',
    images: ['/og.png'],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
