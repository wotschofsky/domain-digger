import type { NextConfig } from 'next';

import { getSponsorImageRemotePatterns } from './lib/sponsors';

const getNextConfig = async (): Promise<NextConfig> => ({
  cacheComponents: true,
  env: {
    // A stale browser bundle reports its own deployment, not the one ingesting
    // the log.
    NEXT_PUBLIC_DEPLOYMENT_COMMIT: process.env.VERCEL_GIT_COMMIT_SHA ?? 'local',
    NEXT_PUBLIC_DEPLOYMENT_ID: process.env.VERCEL_DEPLOYMENT_ID ?? 'local',
  },
  partialPrefetching: false,
  reactStrictMode: false,
  reactCompiler: true,
  turbopack: {
    rules: {
      '*.svg': {
        loaders: ['@svgr/webpack'],
        as: '*.js',
      },
    },
  },
  images: {
    remotePatterns: [
      {
        hostname: 'static.wsky.dev',
        pathname: '/branding/**',
      },
      ...(await getSponsorImageRemotePatterns()),
    ],
    formats: ['image/avif', 'image/webp'],
  },
  redirects: async () => [
    {
      source: '/lookup',
      destination: '/',
      permanent: true,
    },
  ],
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        {
          key: 'X-Frame-Options',
          value: 'SAMEORIGIN',
        },
        {
          key: 'X-Content-Type-Options',
          value: 'nosniff',
        },
      ],
    },
  ],
  experimental: {
    // Compiles route.go handlers; needs Go on PATH for dev and build
    goRoutes: true,
    // Native Rust port of the React Compiler instead of the Babel transform
    turbopackRustReactCompiler: true,
    // Dev and build: drop stale compilation work from memory and the disk cache
    turbopackGc: true,
    // Dev only: compile client-side import() targets on first request
    turbopackLazyDynamicImports: true,
    staleTimes: {
      dynamic: 60,
      static: 300,
    },
  },
  outputFileTracingIncludes: {
    // Tracing keys are picomatch globs: unescaped, [domain] is also a character
    // class and would match routes such as /lookup/d/subdomains.
    '/lookup/\\[domain\\]/subdomains': ['./bin/subfinder'],
  },
});

export default getNextConfig;
