import { type RecordType, toCanonicalDnsName } from './base';

const MAX_RECURSION_DEPTH = 20;
// Distinct requests per walk, like BIND's max-recursion-queries: depth alone
// lets a crafted zone fork 4^depth sub-walks through 4 fresh glueless NS names
// a level. Reuse is free (the step budget bounds it). A deep all-glueless walk
// stays under ~30; packets cap near 5x (2 UDP+TCP tries, a plain-DNS retry).
const MAX_CANDIDATES_PER_WALK = 50;
// Must exceed a blackholed server's retries (2 x 1s, up to 1s more for an EDNS
// rejection) to leave room for a healthy fallback, while all-blackholed
// candidates stay bounded. A UDP-truncated server stalling over TCP costs up
// to 6s (7s after an EDNS rejection), reaching this; raise it if that shows up.
const FALLBACK_DEADLINE_MS = 6_000;

// Name case and a trailing dot don't make a request distinct.
const REQUEST_KEY = (
  domain: string,
  recordType: RecordType,
  nameserver: string,
) => `${toCanonicalDnsName(domain)} ${recordType} ${nameserver}`;

type SharedState<Response, Result> = {
  deadlineAt: number;
  remaining: number;
  remainingSteps: number;
  requests: Map<string, Promise<Response>>;
  fallback?: Result;
  timedOut?: true;
};

// One top-level walk, seen through immutable per-branch contexts:
// - Every branch (referrals, glueless sub-lookups) shares the deadline,
//   budgets, sent requests and fallback, so no delegation level stacks a fresh
//   allowance. Depth and ancestry are per branch; deeper steps derive new ones.
// - Reusing a sent request, a rejection included, costs no slot or packets.
// - A new walk gets fresh budgets and can retry rejected requests (transport
//   failures); the resolver keeps resolved ones cached, rcode failures too.
export class WalkContext<Response, Result> {
  private constructor(
    private readonly shared: SharedState<Response, Result>,
    private readonly depth: number,
    // Request keys ("name type nameserver") and NS-name keys ("NS name")
    // this branch descends from.
    private readonly ancestors: ReadonlySet<string>,
    // Whether this branch may ask servers above the registrable domain the
    // shared referral probe instead of its own question (see the resolver).
    readonly probes = true,
  ) {}

  // A fallback is adopted only if the whole walk fails or times out, so an
  // answering sibling still wins. Unlike the deadline, the timeout ends the
  // walk at once, but sent requests run out their retries (up to ~7s) in the
  // background; thread an AbortSignal through them if that load shows up.
  static async run<Response, Result>(
    walk: (context: WalkContext<Response, Result>) => Promise<Result>,
    fallbackDeadlineMs = FALLBACK_DEADLINE_MS,
    timeout?: { ms: number; error: () => Error },
  ): Promise<Result> {
    const context = new WalkContext<Response, Result>(
      {
        deadlineAt: Date.now() + fallbackDeadlineMs,
        remaining: MAX_CANDIDATES_PER_WALK,
        remainingSteps: MAX_CANDIDATES_PER_WALK * MAX_RECURSION_DEPTH,
        requests: new Map(),
      },
      0,
      new Set(),
    );

    let timer: NodeJS.Timeout | undefined;

    const expired = new Promise<never>((_, reject) => {
      if (timeout)
        timer = setTimeout(() => {
          // Whatever the walk left running starts no further step or
          // request.
          context.shared.timedOut = true;
          context.shared.remaining = 0;
          context.shared.remainingSteps = 0;
          reject(timeout.error());
        }, timeout.ms);
    });

    try {
      return await Promise.race([walk(context), expired]);
    } catch (error) {
      if (context.shared.fallback) return context.shared.fallback;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  // Counts a step. Cached responses cost no packets, yet a crafted or
  // misconfigured graph can fork exponentially through them, so steps are
  // bounded apart from requests.
  enter(domain: string, recordType: RecordType): void {
    if (this.shared.remainingSteps-- <= 0) {
      throw new Error(
        `DNS traversal budget exhausted while resolving ${domain}`,
      );
    }

    if (this.depth > MAX_RECURSION_DEPTH) {
      throw new Error(
        `Max recursion depth exceeded while resolving ${domain} (type ${recordType})`,
      );
    }
  }

  get hasStepsLeft(): boolean {
    return this.shared.remainingSteps > 0;
  }

  // Set once the walk's timeout fired: what still runs is leftover work.
  get timedOut(): boolean {
    return this.shared.timedOut ?? false;
  }

  // Past the deadline, a step stops trying fallback nameservers.
  get pastDeadline(): boolean {
    return Date.now() >= this.shared.deadlineAt;
  }

  // Sends a request once per walk:
  // - A repeat shares the pending response, unless this branch descends from
  //   it. That one is a 'loop': a circular glueless dependency, recursing in
  //   microtasks once a round trip or two cached its replies, stops before it
  //   spends the step budget a slower sibling needs.
  // - 'exhausted' when a new request finds the distinct-request cap spent.
  send(
    domain: string,
    recordType: RecordType,
    nameserver: string,
    load: () => Promise<Response>,
  ): Promise<Response> | 'loop' | 'exhausted' {
    const key = REQUEST_KEY(domain, recordType, nameserver);
    if (this.ancestors.has(key)) return 'loop';

    let pending = this.shared.requests.get(key);

    if (!pending) {
      if (this.shared.remaining <= 0) return 'exhausted';
      this.shared.remaining--;
      pending = load();
      this.shared.requests.set(key, pending);
    }

    return pending;
  }

  // Of `nameservers`, those this walk sent a request for `domain` of any of
  // `recordTypes` to.
  filterQueried(
    domain: string,
    recordTypes: readonly RecordType[],
    nameservers: string[],
  ): string[] {
    return nameservers.filter((nameserver) =>
      recordTypes.some((recordType) =>
        this.shared.requests.has(REQUEST_KEY(domain, recordType, nameserver)),
      ),
    );
  }

  // The outcome of every request this walk sent for `domain`, of any type.
  settleRequests(domain: string): Promise<PromiseSettledResult<Response>[]> {
    const prefix = `${toCanonicalDnsName(domain)} `;

    return Promise.allSettled(
      [...this.shared.requests]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, pending]) => pending),
    );
  }

  // Same depth, but the request joins this branch's ancestry, so sending it
  // again below is a 'loop'.
  continueFrom(
    domain: string,
    recordType: RecordType,
    nameserver: string,
  ): WalkContext<Response, Result> {
    return this.branch(this.depth, REQUEST_KEY(domain, recordType, nameserver));
  }

  // This branch, one delegation level down.
  descend(): WalkContext<Response, Result> {
    return this.branch(this.depth + 1);
  }

  // Re-walks once a failed cached cut is evicted, from the deepest cut still
  // cached (for DS, above the name) or the root. It asks the walk's question,
  // not the probe, which stays cached for the lookup and would replay its
  // referral to the servers that just failed. No server gets it twice.
  rewalk(): WalkContext<Response, Result> {
    return new WalkContext(this.shared, this.depth + 1, this.ancestors, false);
  }

  // An NS name already being resolved up this branch is circular whatever
  // servers it goes through, so it stops here once, not once per server order.
  forkNsLookup(name: string): WalkContext<Response, Result> {
    const key = `NS ${toCanonicalDnsName(name)}`;

    if (this.ancestors.has(key)) {
      throw new Error(`circular NS dependency (${name})`);
    }

    return this.branch(this.depth + 1, key);
  }

  // The first fallback offered anywhere in the walk is kept. Later ones are
  // built only to be dropped, a few strings per failed NS referral; expose a
  // check first if building one gets expensive.
  offerFallback(result: Result): void {
    this.shared.fallback ??= result;
  }

  private branch(depth: number, ancestor?: string) {
    return new WalkContext(
      this.shared,
      depth,
      ancestor ? new Set([...this.ancestors, ancestor]) : this.ancestors,
      this.probes,
    );
  }
}
