import { log } from 'evlog';
import { cacheLife } from 'next/cache';
import { connection } from 'next/server';

import { env } from '@/env';

export const GITHUB_SPONSOR_USERNAME = 'wotschofsky';

export type Sponsor = {
  id: string;
  name: string;
  logoUrl: string;
  githubAvatar?: boolean;
  url: string;
};

type SponsorsQueryResponse = {
  errors?: unknown;
  data: {
    user: {
      sponsorshipsAsMaintainer: {
        nodes: {
          sponsorEntity: {
            login: string;
            name: string | null;
            url: string;
            avatarUrl: string;
            websiteUrl: string | null;
          };
          tier: {
            id: string;
          } | null;
        }[];
      };
    };
  };
};

const buildSponsorUrl = (baseUrl: string) => {
  try {
    const url = new URL(baseUrl);
    url.searchParams.set('ref', 'domain-digger');
    return url.toString();
  } catch {
    return `https://${baseUrl}?ref=domain-digger`;
  }
};

const fetchGitHubSponsors = async () => {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    },
    body: JSON.stringify({
      query: `
        query SponsorsQuery($username: String!) {
          user(login: $username) {
            sponsorshipsAsMaintainer(first: 100) {
              nodes {
                sponsorEntity {
                  ... on User {
                    login
                    name
                    url
                    avatarUrl(size: 128)
                    websiteUrl
                  }
                  ... on Organization {
                    login
                    name
                    url
                    avatarUrl(size: 128)
                    websiteUrl
                  }
                }
                tier {
                  id
                }
              }
            }
          }
        }
      `,
      variables: {
        username: GITHUB_SPONSOR_USERNAME,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`GitHub sponsors request failed (${response.status})`);
  }

  const body: SponsorsQueryResponse = await response.json();
  if (body.errors) {
    throw new Error('GitHub sponsors query failed');
  }

  const tiers = env.GITHUB_SPONSORS_FEATURED_TIERS;
  const sponsors: Sponsor[] = [];
  const { nodes } = body.data.user.sponsorshipsAsMaintainer;
  for (const { sponsorEntity, tier } of nodes) {
    if (!tier || (tiers && !tiers.includes(tier.id))) continue;

    const logoUrl = sponsorEntity?.avatarUrl;
    if (!logoUrl?.startsWith('https://avatars.githubusercontent.com/'))
      continue;

    sponsors.push({
      id: sponsorEntity.login,
      name: sponsorEntity.name || sponsorEntity.login,
      logoUrl,
      githubAvatar: true,
      url: sponsorEntity.websiteUrl || sponsorEntity.url,
    });
  }
  return sponsors;
};

const withReferral = (sponsor: Sponsor) => ({
  ...sponsor,
  url: buildSponsorUrl(sponsor.url),
});

export const manualSponsors = (env.SPONSORS ?? []).map(withReferral);

const getCachedGitHubSponsors = async () => {
  'use cache';
  try {
    const sponsors = await fetchGitHubSponsors();
    cacheLife({ revalidate: 60 * 60 * 24 });
    return sponsors;
  } catch {
    log.warn({ message: 'github_sponsors_failed' });
    cacheLife({ revalidate: 5 * 60 });
    return [];
  }
};

export const getAllSponsors = async (): Promise<Sponsor[]> => {
  if (!env.GITHUB_TOKEN) return manualSponsors;

  // Keep the first cache fill out of landing page prerendering.
  await connection();
  const githubSponsors = await getCachedGitHubSponsors();
  return [...manualSponsors, ...githubSponsors.map(withReferral)];
};
