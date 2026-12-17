import { expect, it, vi } from 'vitest';

import { metadata } from './page';

vi.mock('../_components/landing-page', () => ({}));

it('uses the map landing URL for both canonical and Open Graph links', () => {
  expect(metadata.alternates?.canonical).toBe('/map');
  expect(metadata.openGraph?.url).toBe('/map');
});
