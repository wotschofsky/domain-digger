'use client';

import { useSearchParams } from 'next/navigation';
import { type FC, Fragment, type ReactNode } from 'react';

type SearchScopeProps = {
  children: ReactNode;
};

// Next.js keeps an error or not-found state until the pathname changes, so
// another source or forced name alone would leave the old state on screen.
export const SearchScope: FC<SearchScopeProps> = ({ children }) => (
  <Fragment key={useSearchParams().toString()}>{children}</Fragment>
);
