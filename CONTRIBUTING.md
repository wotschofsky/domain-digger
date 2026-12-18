# Contributing to Domain Digger

> Read [SETUP.md](./SETUP.md) for how to run the app locally or deploy it 👀

Small bug fixes are always very much welcome. For features, you're encouraged to open an issue first.

## Code Style

Unless otherwise required by Next.js, components are created as arrow functions annotated with `FC` and exported as named exports.

Files are named in kebab-case (e.g. `bookmarklet-link.tsx`).

The codebase can and should be formatted with Prettier using `pnpm format`.

## Testing

The UI may remain untested for now, while the core business logic located in `/lib` should have appropriate tests. Tests are run through Vitest.

The resolver tests compare Domain Digger with `dig` on localhost. CI requires `dig`. Local runs warn and skip these comparisons if it is missing. Ubuntu users can install it with `sudo apt-get install bind9-dnsutils`. macOS includes it.

## Submitting changes

Once submitted as a PR, all changes will receive a preview deployment through Vercel.
