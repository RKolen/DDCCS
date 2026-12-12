import type { ReactElement, ReactNode } from 'react';
import '../../../frontend/src/styles/reset.css';
import '../../../frontend/src/styles/tokens.css';
import '../../../frontend/src/styles/global.css';

export const metadata = {
  title: 'D&D Consultant',
};

export default function RootLayout({ children }: { children: ReactNode }): ReactElement {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
