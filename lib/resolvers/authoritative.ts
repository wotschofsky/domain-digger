import { randomInt } from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';

import DataLoader from 'dataloader';
import dnsPacket, {
  type Answer,
  type DecodedPacket,
  type OptAnswer,
  type Packet,
  type Question,
  type RrsigData,
  type StringAnswer,
} from 'dns-packet';
import { getDomain } from 'tldts';

import { retry } from '@/lib/utils';

import { UserFacingError } from '../user-facing-error';
import {
  DnsResolver,
  type RawRecord,
  type RecordType,
  type ResolverResponse,
  toCanonicalDnsName,
} from './base';
import { isPublicIp } from './ip-filter';
import { WalkContext } from './walk-context';

type RawAnswer = Extract<Answer, { type: RecordType }>;

// Healthy answers in replayed logged lookups took p99 under 400ms, all under
// 600ms; waiting longer on a dropped one only delays the retry. TCP adds a
// handshake round trip. A server always slower than this never gets through:
// raise these if slow but working servers time out.
const UDP_TIMEOUT_MS = 1000;
const TCP_TIMEOUT_MS = 2000;
// One more attempt at the same server before the walk moves on to the next.
const RETRIES_PER_SERVER = 1;

// EDNS OPT for UDP queries: plain DNS caps UDP at 512 bytes, which root
// referrals for many-NS TLDs (.com, .net) exceed, forcing TCP. 1232 bytes stay
// unfragmented on nearly all paths (DNS Flag Day 2020); larger answers still go
// to TCP. TCP gets it only for DNSSEC: the DNSSEC OK (DO) bit asks for RRSIGs.
const buildEdnsOptRecord = (dnssecOk: boolean) => ({
  type: 'OPT' as const,
  name: '.',
  udpPayloadSize: 1232,
  extendedRcode: 0,
  ednsVersion: 0,
  flags: dnssecOk ? dnsPacket.DNSSEC_OK : 0,
  flag_do: dnssecOk,
  options: [],
});

// Rejects an upward referral to the root ('' never matches) and NS for a
// foreign zone, which must not steer the walk.
const isInBailiwick = (wantName: string, zone: string): boolean =>
  wantName === zone || wantName.endsWith(`.${zone}`);

// Walks share one probe per name and server at public suffixes (root, TLDs):
// - Their servers normally refer names at or below the registrable domain
//   onward, whatever the type but DS (see probesZone).
// - They rate-limit identical referrals: a records page's 14 walks asking one
//   name at once lost part of that burst, a full timeout per drop.
// - A re-walk asks its own question instead (see WalkContext.rewalk).
// - Probing walks share its fate: a server that drops it twice is skipped by
//   all, and all follow its one referral to the same first four glue
//   addresses. Ask each type's own question where it failed if that shows up.
const PROBE_TYPE = 'A';

// ICANN suffixes only: a private one (github.io, ...) is often served directly
// by its owner's servers rather than referred onward.
const getRegistrableDomain = (domain: string): string | null =>
  getDomain(toCanonicalDnsName(domain), {
    allowPrivateDomains: false,
    validateHostname: false,
  });

// Whether `zone` belongs to the domain's owner. A root or registry server
// refusing says nothing about the domain.
const isOwnZone = (domain: string, zone: string): boolean => {
  const registrable = getRegistrableDomain(domain);
  return registrable !== null && isInBailiwick(zone, registrable);
};

const probesZone = (
  domain: string,
  recordType: RecordType,
  zone: string,
): boolean => {
  // DS is answered by its parent's servers, which the probe would be referred
  // past. Skipped above the parent too (the root for example.com), one more
  // request there; probe while the cut is above the DS owner's parent if that
  // matters.
  if (recordType === 'DS') return false;

  const registrable = getRegistrableDomain(domain);
  const cut = toCanonicalDnsName(zone);
  return registrable !== null && (!cut || registrable.endsWith(`.${cut}`));
};

type CandidateVerdict =
  | { kind: 'rcode-error'; rcode: string }
  | { kind: 'deferred' } // non-authoritative, but owns the queried name
  | { kind: 'lame' } // non-authoritative, no owned answer, no referral
  | { kind: 'usable' }; // authoritative, or an in-bailiwick referral to follow

// A non-authoritative reply cannot mask its siblings: data, and negative
// answers per RFC 2308, come from the AA server. One owning the queried name
// (e.g. an open resolver in the NS set) ends the walk only once every better
// candidate failed. A stray A in additionals delegates nothing.
const classifyCandidateResponse = (
  packet: Packet,
  wantName: string,
): CandidateVerdict => {
  const rcode = packet.rcode;

  if (rcode !== undefined && rcode !== 'NOERROR' && rcode !== 'NXDOMAIN') {
    return { kind: 'rcode-error', rcode };
  }

  // flag_aa only exists on decoded packets; encode-side Packet lacks it.
  if ((packet as DecodedPacket).flag_aa) return { kind: 'usable' };

  const ownsAnswer = packet.answers?.some(
    (answer) => toCanonicalDnsName(answer.name) === wantName,
  );

  if (ownsAnswer) return { kind: 'deferred' };

  const hasReferral = [
    ...(packet.authorities ?? []),
    ...(packet.additionals ?? []),
  ].some(
    (record) =>
      record.type === 'NS' &&
      isInBailiwick(wantName, toCanonicalDnsName(record.name)),
  );

  return hasReferral ? { kind: 'usable' } : { kind: 'lame' };
};

// Only a referral onward or an authoritative NXDOMAIN (a missing name has no
// type) settles the probe for every walk sending it. Anything else (an answer,
// NODATA, an error rcode, a lame reply) is specific to the type asked.
const answersEveryType = (packet: Packet, wantName: string): boolean => {
  const ownsAnswer = packet.answers?.some(
    (answer) => toCanonicalDnsName(answer.name) === wantName,
  );

  if (ownsAnswer) return false;
  if ((packet as DecodedPacket).flag_aa) return packet.rcode === 'NXDOMAIN';

  return classifyCandidateResponse(packet, wantName).kind === 'usable';
};

type DnsResponse = {
  packet: Packet;
  protocol: 'udp' | 'tcp';
  truncated: boolean;
  // Errors of the attempts that failed before this response arrived.
  retries: string[];
};

// A UserFacingError's message is its generic title; the cause carries the
// specifics a trace needs, such as which servers failed and why.
const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) return 'request failed';

  return error.cause instanceof Error
    ? `${error.message}: ${error.cause.message}`
    : error.message;
};

export type AuthoritativeRequest = {
  domain: string;
  recordType: RecordType;
  nameserver: string;
  dnssecOk: boolean;
  // UDP without the EDNS OPT record, for a server that rejects it.
  plainDns?: true;
};

export type AuthoritativeUdpTransport = (
  request: AuthoritativeRequest,
) => Promise<DecodedPacket>;

export type AuthoritativeTcpTransport = (
  request: AuthoritativeRequest,
) => Promise<Packet>;

export type AuthoritativeResolverOptions = {
  udpTransport?: AuthoritativeUdpTransport;
  tcpTransport?: AuthoritativeTcpTransport;
  rootServers?: () => Promise<string[]>;
  // Budget for trying fallback nameservers, shared by the whole walk (see
  // WalkContext). Injectable for tests.
  fallbackDeadlineMs?: number;
  // Time after which a walk gives up wherever it is. Injectable for tests.
  timeoutMs?: number;
  // Sets the DO bit on every query, so authoritative servers include RRSIGs.
  dnssecOk?: boolean;
};

// A server without EDNS answers a query carrying OPT with FORMERR (RFC 6891 §7)
// or NOTIMP, and no OPT record. One without our version 0 answers BADVERS (RFC
// 6891 §6.1.3): RCODE 16, whose upper bits sit in its OPT record, so the
// header reads NOERROR.
const rejectsEdns = (packet: Packet): boolean => {
  const opt = packet.additionals?.find(
    (record): record is OptAnswer => record.type === 'OPT',
  );

  return opt
    ? opt.extendedRcode === 1 && packet.rcode === 'NOERROR'
    : packet.rcode === 'FORMERR' || packet.rcode === 'NOTIMP';
};

// A records page renders once every walk ends: one walk reaching the 15s
// function limit would discard every resolved type. Leaves room for the page's
// other lookups; DNSSEC chain walks get it too, inside the DNSSEC page's 12s
// deadline.
const WALK_TIMEOUT_MS = 8_000;

export const isMatchingDnsResponse = (
  packet: Packet,
  id: number,
  domain: string,
  recordType: RecordType,
  // For queries with a plain-DNS retry: an EDNS rejection may echo no question
  // (mail.protection.outlook.com sends a bare FORMERR) and must still reach it.
  acceptBareEdnsRejection = false,
): boolean =>
  packet.type === 'response' &&
  packet.id === id &&
  ((acceptBareEdnsRejection &&
    !packet.questions?.length &&
    rejectsEdns(packet)) ||
    Boolean(
      packet.questions?.some(
        (question) =>
          question.type === recordType &&
          toCanonicalDnsName(question.name) === toCanonicalDnsName(domain),
      ),
    ));

// A walk's final answer. `zone` is the zone cut whose servers gave it: the
// deepest delegation followed, or the root.
type WalkResult = {
  answers: RawAnswer[];
  trace: string[];
  rcode?: string;
  zone: string;
  // RRSIGs covering the queried type, sent only with the dnssecOk option.
  coveringRrsigs?: RrsigData[];
};

// Its fallback result is an NS query's parent delegation, offered when every
// delegated server fails.
type Walk = WalkContext<DnsResponse, WalkResult>;

type FetchRecordsParams = {
  domain: string;
  recordType: RecordType;
  nameservers?: string[];
  // The zone cut `nameservers` were delegated for.
  zone?: string;
  trace?: string[];
  walk: Walk;
};

export class AuthoritativeResolver extends DnsResolver {
  public constructor(
    private readonly options: AuthoritativeResolverOptions = {},
  ) {
    super();
  }

  // Fetched and parsed once per instance for every walk step that starts at the
  // root. A failed attempt is not cached.
  private rootServersPromise?: Promise<string[]>;

  private getRootServers(): Promise<string[]> {
    const loadRootServers =
      this.options.rootServers ?? (() => this.fetchRootServers());

    this.rootServersPromise ??= loadRootServers().catch((error) => {
      this.rootServersPromise = undefined;
      throw error;
    });

    return this.rootServersPromise;
  }

  private async fetchRootServers() {
    let response: Response;

    try {
      response = await fetch('https://www.internic.net/domain/named.root', {
        next: {
          revalidate: 7 * 24 * 60 * 60,
        },
      });
    } catch (error) {
      throw new UserFacingError(
        {
          title: "Couldn't reach InterNIC root servers list",
          description:
            "We couldn't complete the request to the InterNIC root servers list. Please try again shortly.",
          retryable: true,
        },
        { cause: error },
      );
    }

    if (!response.ok) {
      throw new UserFacingError(
        {
          title: 'InterNIC root servers list is unavailable',
          description:
            'The InterNIC root servers list returned an error and may be temporarily down. Please try again shortly.',
          retryable: true,
        },
        {
          cause: new Error(
            `Failed to fetch root servers: HTTP ${response.status}`,
          ),
        },
      );
    }

    const body = await response.text();

    // TODO Support IPv6
    const aRecords = body.match(/\sA\s+(.+)/g);

    if (!aRecords) {
      throw new UserFacingError(
        {
          title: "Couldn't reach InterNIC root servers list",
          description:
            "We couldn't complete the request to the InterNIC root servers list. Please try again shortly.",
          retryable: true,
        },
        { cause: new Error('Failed to parse root servers') },
      );
    }

    const ipAddresses = aRecords?.map(
      (l) => l.replaceAll(/\s+/g, ' ').split(' ')[2],
    );

    return ipAddresses;
  }

  private formatRecord(record: Answer): string {
    switch (record.type) {
      case 'A':
      case 'AAAA':
      case 'CNAME':
      case 'DNAME':
      case 'PTR':
        return record.data;
      case 'TXT':
        if (Array.isArray(record.data)) {
          return record.data
            .map((item) => (item instanceof Buffer ? item.toString() : item))
            .join(' ');
        } else if (record.data instanceof Buffer) {
          return record.data.toString();
        } else {
          return record.data.toString();
        }
      case 'CAA':
        return `${record.data.flags} ${record.data.tag} "${record.data.value}"`;
      case 'DNSKEY':
        return `${record.data.flags} ${
          record.data.algorithm
        } ${record.data.key.toString('base64')}`;
      case 'DS':
        return `${record.data.keyTag} ${record.data.algorithm} ${
          record.data.digestType
        } ${record.data.digest.toString('hex').toUpperCase()}`;
      case 'MX':
        return `${record.data.preference} ${record.data.exchange}`;
      case 'NAPTR':
        return `${record.data.order} ${record.data.preference} "${record.data.flags}" "${record.data.services}" "${record.data.regexp}" ${record.data.replacement}`;
      case 'NS':
        return record.data;
      case 'RRSIG':
        return `${record.data.typeCovered} ${record.data.algorithm} ${record.data.labels} ${record.data.originalTTL} ${record.data.expiration} ${record.data.inception} ${record.data.keyTag} ${record.data.signersName} ${record.data.signature.toString('base64')}`;
      case 'SOA':
        return `${record.data.mname} ${record.data.rname} ${record.data.serial} ${record.data.refresh} ${record.data.retry} ${record.data.expire} ${record.data.minimum}`;
      case 'SRV':
        return `${record.data.priority} ${record.data.weight} ${record.data.port} ${record.data.target}`;
      default:
        return 'Unknown Record Type';
    }
  }

  private async sendUdpRequest({
    domain,
    recordType,
    nameserver,
    dnssecOk,
    plainDns,
  }: AuthoritativeRequest) {
    // Cryptographically secure randomInt, not Math.random: a predictable ID
    // eases off-path spoofing.
    const id = randomInt(0, 65536);

    const packetBuffer = dnsPacket.encode({
      type: 'query',
      id,
      questions: [{ type: recordType, name: domain } as Question],
      additionals: plainDns ? [] : [buildEdnsOptRecord(dnssecOk)],
    });

    return new Promise<DecodedPacket>((resolve, reject) => {
      const socket = dgram.createSocket('udp4');

      let settled = false;

      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        socket.close();
      };

      const timeout = setTimeout(() => {
        cleanup();

        reject(
          new Error(
            `Request to ${nameserver} for domain ${domain}, type ${recordType} timed out after ${UDP_TIMEOUT_MS}ms`,
          ),
        );
      }, UDP_TIMEOUT_MS);

      socket.on('message', (message: Buffer, remote) => {
        if (remote.address !== nameserver || remote.port !== 53) return;

        let packet: DecodedPacket;

        try {
          packet = dnsPacket.decode(message);
        } catch {
          return;
        }

        if (
          !isMatchingDnsResponse(
            packet,
            id,
            domain,
            recordType,
            !plainDns && !dnssecOk,
          )
        )
          return;

        cleanup();
        resolve(packet);
      });

      socket.on('error', (error) => {
        cleanup();
        reject(error);
      });

      socket.send(packetBuffer, 0, packetBuffer.length, 53, nameserver);
    });
  }

  private async sendTcpRequest({
    domain,
    recordType,
    nameserver,
    dnssecOk,
  }: AuthoritativeRequest) {
    const id = randomInt(0, 65536);

    const packetBuffer = dnsPacket.streamEncode({
      type: 'query',
      id,
      questions: [{ type: recordType, name: domain } as Question],
      ...(dnssecOk && { additionals: [buildEdnsOptRecord(true)] }),
    });

    return new Promise<Packet>((resolve, reject) => {
      const socket = net.createConnection(53, nameserver, () => {
        socket.write(packetBuffer);
      });

      let settled = false;

      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        socket.destroy();
      };

      const timeout = setTimeout(() => {
        cleanup();

        reject(
          new Error(
            `TCP request to ${nameserver} for domain ${domain}, type ${recordType} timed out after ${TCP_TIMEOUT_MS}ms`,
          ),
        );
      }, TCP_TIMEOUT_MS);

      const chunks: Buffer[] = [];

      socket.on('data', (data: Buffer) => {
        chunks.push(data);
        const buf = Buffer.concat(chunks);

        // TCP DNS messages are prefixed with a 2-byte length field.
        if (buf.length >= 2) {
          const msgLen = buf.readUInt16BE(0);

          if (buf.length >= 2 + msgLen) {
            let packet: Packet;

            try {
              // Not streamDecode: it reads past the declared length into
              // whatever bytes follow.
              packet = dnsPacket.decode(buf.subarray(2, 2 + msgLen));
            } catch (error) {
              // A throw here would escape the socket listener uncaught.
              cleanup();

              reject(
                new Error('Could not decode the TCP DNS response', {
                  cause: error,
                }),
              );

              return;
            }

            if (!isMatchingDnsResponse(packet, id, domain, recordType)) {
              cleanup();
              reject(new Error('DNS response did not match the TCP query'));
              return;
            }

            cleanup();
            resolve(packet);
          }
        }
      });

      // A server that closes before a complete frame never finishes it, so
      // fail now rather than wait out the timeout.
      socket.on('end', () => {
        cleanup();

        reject(
          new Error('TCP connection closed before a full DNS response arrived'),
        );
      });

      socket.on('error', (error) => {
        cleanup();
        reject(error);
      });
    });
  }

  private async sendRequest(
    request: AuthoritativeRequest,
    edns: { rejected: boolean },
  ): Promise<Omit<DnsResponse, 'retries'>> {
    // UDP first: answers past the EDNS payload size, or 512 bytes (RFC 1035)
    // for a plain query, come back truncated with TC set and go again over
    // TCP, which carries up to 64 KB.
    const sendUdp = (udpRequest: AuthoritativeRequest) =>
      this.options.udpTransport
        ? this.options.udpTransport(udpRequest)
        : this.sendUdpRequest(udpRequest);

    if (edns.rejected) request = { ...request, plainDns: true };
    let udpResponse = await sendUdp(request);

    // A server without EDNS may still answer plain DNS, so the query goes again
    // without it, as do the request's later attempts. DNSSEC needs the DO bit,
    // so it gets no plain retry.
    if (rejectsEdns(udpResponse) && !request.dnssecOk && !edns.rejected) {
      edns.rejected = true;
      request = { ...request, plainDns: true };
      udpResponse = await sendUdp(request);
    }

    if (udpResponse.flag_tc) {
      const packet = this.options.tcpTransport
        ? await this.options.tcpTransport(request)
        : await this.sendTcpRequest(request);

      return { packet, protocol: 'tcp', truncated: true };
    }

    return { packet: udpResponse, protocol: 'udp', truncated: false };
  }

  private requestLoader = new DataLoader<
    AuthoritativeRequest,
    DnsResponse,
    string
  >(
    async (keys) =>
      Promise.all(
        keys.map(async (request) => {
          const retries: string[] = [];
          // Shared by this request's attempts but not per server: each other
          // name or type sent to a server rejecting EDNS pays one more round
          // trip first. Key it by nameserver if that shows up.
          const edns = { rejected: false };

          try {
            const response = await retry(
              () => this.sendRequest(request, edns),
              RETRIES_PER_SERVER,
              (error: unknown) => retries.push(describeError(error)),
            );

            return { ...response, retries };
          } catch {
            // Repeated errors (usually timeouts) collapse into one entry.
            return new Error(
              `${[...new Set(retries)].join('; ')} (${retries.length} attempts)`,
            );
          }
        }),
      ),
    {
      // A batch settles as one Promise.all, so a slow request would hold
      // back every request sent in the same tick: the NS lookup race and the
      // parallel record types.
      batch: false,
      cacheKeyFn: (key) => JSON.stringify(key),
    },
  );

  // `exhausted` marks a spent request budget, which also ends the walk's step.
  private async ask(
    walk: Walk,
    domain: string,
    recordType: RecordType,
    nameserver: string,
  ): Promise<DnsResponse | { failure: string; exhausted?: true }> {
    const loaderKey = {
      domain,
      recordType,
      nameserver,
      dnssecOk: this.options.dnssecOk ?? false,
    };

    const pending = walk.send(domain, recordType, nameserver, () =>
      this.requestLoader.load(loaderKey),
    );

    if (pending === 'loop') return { failure: 'DNS referral loop detected' };

    if (pending === 'exhausted')
      return {
        failure: 'skipped, candidate budget exhausted',
        exhausted: true,
      };

    try {
      return await pending;
    } catch (error) {
      // DataLoader caches rejections; clear the key so a transient failure
      // doesn't poison every later walk. This walk keeps the rejection.
      this.requestLoader.clear(loaderKey);
      return { failure: describeError(error) };
    }
  }

  // Zone cut -> public IPs from referrals, so later names under a known cut
  // start there (the DataLoader keys on the final name). Only the two methods
  // below write it: first writer wins and only suffixes of the queried name are
  // cached, so a deeper, less-trusted server can't overwrite its parents'.
  private delegationCache = new Map<string, string[]>();

  // release and replace act only while the entry is still this referral's, so
  // they never drop or overwrite another walk's.
  private cacheDelegation(zoneCut: string, domain: string, ips: string[]) {
    const zone = toCanonicalDnsName(zoneCut);
    const name = toCanonicalDnsName(domain);

    if (
      !this.delegationCache.has(zone) &&
      (name === zone || name.endsWith(`.${zone}`))
    ) {
      this.delegationCache.set(zone, ips);
    }

    const isOwned = () => this.delegationCache.get(zone) === ips;

    return {
      release: () => {
        if (isOwned()) this.delegationCache.delete(zone);
      },
      replace: (next: string[]) => {
        if (isOwned()) this.delegationCache.set(zone, next);
      },
    };
  }

  // The deepest cached cut above `domain`. evict drops it whoever wrote it:
  // its servers all failed, so it may be stale.
  private getCachedDelegation(
    domain: string,
    recordType: RecordType,
  ): { zone: string; ips: string[]; evict: () => void } | undefined {
    const labels = toCanonicalDnsName(domain).split('.').filter(Boolean);
    // DS lives in the parent zone: the child's own servers answer it with
    // NODATA, which would read as "no DS". So start at the parent.
    const start = recordType === 'DS' ? 1 : 0;
    for (let i = start; i < labels.length; i++) {
      const zone = labels.slice(i).join('.');
      const ips = this.delegationCache.get(zone);

      if (ips)
        return { zone, ips, evict: () => this.delegationCache.delete(zone) };
    }

    return undefined;
  }

  private async fetchRecordsRaw({
    domain,
    recordType,
    nameservers,
    zone: delegatedZone,
    trace = [],
    walk,
  }: FetchRecordsParams): Promise<WalkResult> {
    walk.enter(domain, recordType);

    const cached = nameservers?.length
      ? undefined
      : this.getCachedDelegation(domain, recordType);

    const candidateNameservers =
      nameservers && nameservers.length
        ? nameservers
        : (cached?.ips ?? (await this.getRootServers()).slice(0, 4));

    const zone = (nameservers?.length ? delegatedZone : cached?.zone) || '.';

    if (cached) {
      trace = [
        ...trace,
        `${recordType} ${domain} -> starting at cached delegation ${cached.zone}: ${cached.ips.join(', ')}`,
      ];

      if (isOwnZone(domain, cached.zone))
        walk.delegations.addCachedDelegation(domain, cached.zone, cached.ips);
    }

    const wantName = toCanonicalDnsName(domain);

    const probeType =
      walk.probes && probesZone(domain, recordType, zone)
        ? PROBE_TYPE
        : recordType;

    let lastResort: { result: DnsResponse; candidate: string } | null = null;
    const failedNameservers: string[] = [];
    let unsupportedRrsigCount = 0;

    // The trace leading up to an accepted response, the adopted lastResort or
    // the parent-delegation fallback. `asked` is the type it answers: the
    // probe's for a shared referral or NXDOMAIN.
    const buildAcceptedTrace = (
      candidate: string,
      { truncated, retries }: DnsResponse,
      asked: RecordType,
    ) => {
      const accepted = [...trace];

      if (failedNameservers.length) {
        accepted.push(
          `${recordType} ${domain} -> skipped failed nameservers: ${failedNameservers.join('; ')}`,
        );
      }

      if (retries.length) {
        accepted.push(
          `${asked} ${domain} @ ${candidate} -> retried after ${retries.length} failed attempts: ${retries.join('; ')}`,
        );
      }

      if (truncated) {
        accepted.push(
          `${asked} ${domain} @ ${candidate} (udp) -> answer truncated, retry over tcp`,
        );
      }

      return accepted;
    };

    // A candidate's reply to the probe, if this step sends one, and to the
    // walk's own question unless the probe's reply holds for every type. A
    // failed probe request returns its failure without a second question.
    const query = async (candidate: string) => {
      let asked = probeType;
      let sent = await this.ask(walk, domain, asked, candidate);

      if (
        !('failure' in sent) &&
        asked !== recordType &&
        !answersEveryType(sent.packet, wantName)
      ) {
        // A registry serving some names itself (nic.br on the br servers)
        // answers the probe, so every walk here pays this round trip;
        // remembering such servers would save it.
        asked = recordType;
        sent = await this.ask(walk, domain, asked, candidate);
      }

      return { asked, sent };
    };

    // Fallback candidates start only while the deadline allows:
    // - A blackholed server costs 2s (~8s serially for 4), one stalling over
    //   TCP after a truncated reply up to 6s (7s after an EDNS rejection).
    // - Fast failures (REFUSED, quick rejects) still reach every server unless
    //   slower ones before them spent the deadline.
    // - The first candidate skips the deadline check, so a step past the
    //   deadline still progresses unless the request cap is spent. A skip as a
    //   loop or an already-failed request counts as its failure.
    // - So a walk spends at most MAX_CANDIDATES_PER_WALK retry budgets; its
    //   hard timeout is the backstop for adversarial chains.
    for (const candidate of candidateNameservers) {
      if (failedNameservers.length > 0 && walk.pastDeadline) {
        failedNameservers.push(
          `${candidate}: skipped, fallback deadline exceeded`,
        );

        break;
      }

      const { asked, sent } = await query(candidate);

      if ('failure' in sent) {
        failedNameservers.push(`${candidate}: ${sent.failure}`);
        if (sent.exhausted) break;
        continue;
      }

      const result = sent;
      const verdict = classifyCandidateResponse(result.packet, wantName);

      const retried = result.retries.length
        ? ` after ${result.retries.length} failed attempts (${result.retries.join('; ')})`
        : '';

      if (verdict.kind === 'rcode-error') {
        failedNameservers.push(`${candidate}: DNS ${verdict.rcode}${retried}`);

        if (verdict.rcode === 'REFUSED')
          walk.delegations.addRefusal(domain, asked, candidate);

        if (verdict.rcode === 'REFUSED' || verdict.rcode === 'NOTIMP') {
          unsupportedRrsigCount++;
        }

        continue;
      }

      if (verdict.kind === 'deferred') {
        lastResort ??= { result, candidate };

        failedNameservers.push(
          `${candidate}: non-authoritative answer, deferred${retried}`,
        );

        continue;
      }

      if (verdict.kind === 'lame') {
        failedNameservers.push(
          `${candidate}: lame response (no relevant answer, not authoritative)${retried}`,
        );

        continue;
      }

      // Usable: an answer or NODATA returns, a referral is followed. A failed
      // referral moves on to the next candidate, which may delegate
      // differently: a broken referral must not mask a healthy sibling.
      const acceptedTrace = buildAcceptedTrace(candidate, result, asked);

      try {
        return await this.resolveAcceptedResponse({
          packet: result.packet,
          protocol: result.protocol,
          candidate,
          domain,
          recordType,
          askedType: asked,
          wantName,
          zone,
          trace: acceptedTrace,
          walk: walk.continueFrom(domain, asked, candidate),
        });
      } catch (error) {
        failedNameservers.push(
          `${candidate}: referral failed (${describeError(error)})`,
        );

        // An NS query whose zone's servers all fail (lame, e.g. at a provider
        // that dropped the zone) still has this parent's delegation, adopted
        // only if the whole walk fails.
        const cut = toCanonicalDnsName(zone);

        if (recordType === 'NS' && (!cut || wantName.endsWith(`.${cut}`))) {
          const delegation = result.packet.authorities?.filter(
            (answer): answer is RawAnswer =>
              answer.type === 'NS' &&
              toCanonicalDnsName(answer.name) === wantName,
          );

          if (delegation?.length)
            walk.offerFallback({
              answers: delegation,
              zone,
              trace: [
                ...acceptedTrace,
                `${asked} ${domain} @ ${candidate} -> referral failed (${describeError(error)}), using parent delegation: ${delegation.map(this.formatRecord).join(', ')}`,
              ],
            });
        }

        continue;
      }
    }

    // A failed cached delegation may be stale (e.g. replaced mid-request), so
    // it is re-walked from the deepest cut still cached or the root, ahead of
    // lastResort, whose deferred answer would mask the healthy server that walk
    // finds. Out of steps, the walk ends below, still without lastResort.
    if (cached) {
      // A timed-out walk only finishes sent requests, so it leaves the
      // delegation to the page's other walks.
      if (!walk.timedOut) cached.evict();

      // Sent requests are not re-sent: the re-walk asks its own question, not
      // the probe, and only of servers not asked it yet (an A walk's own
      // question is the probe).
      if (walk.hasStepsLeft)
        return this.fetchRecordsRaw({
          domain,
          recordType,
          trace: [
            ...trace,
            `${recordType} ${domain} -> cached delegation ${cached.zone} failed (${failedNameservers.join('; ')}), re-walking from root`,
          ],
          walk: walk.rewalk(),
        });
    } else if (lastResort && !walk.timedOut) {
      // The deferred answer beats failing. It owns the name, so it returns as
      // a terminal answer for recordType (the probe never shares owned
      // answers). A timed-out walk adopts none: it may have cut off the
      // authoritative answer, and its leftover NS lookups would cache this.
      const lastResortTrace = buildAcceptedTrace(
        lastResort.candidate,
        lastResort.result,
        recordType,
      );

      lastResortTrace.push(
        `${recordType} ${domain} @ ${lastResort.candidate} -> accepted non-authoritative answer, no better candidate`,
      );

      return this.resolveAcceptedResponse({
        packet: lastResort.result.packet,
        protocol: lastResort.result.protocol,
        candidate: lastResort.candidate,
        domain,
        recordType,
        askedType: recordType,
        wantName,
        zone,
        trace: lastResortTrace,
        walk,
      });
    }

    // Some servers refuse direct RRSIG queries (REFUSED or NOTIMP, mixed within
    // one delegation): read as empty only for RRSIG when every candidate did.
    // Other types, SERVFAIL/FORMERR, skipped candidates and transport failures
    // stay errors.
    const allUnsupported =
      unsupportedRrsigCount === candidateNameservers.length;

    if (allUnsupported && recordType === 'RRSIG') {
      return {
        answers: [],
        zone,
        trace: [
          ...trace,
          `${recordType} ${domain} -> all nameservers returned an error: ${failedNameservers.join('; ')}`,
        ],
      };
    }

    throw new UserFacingError(
      walk.delegations.everyNameserverRefused(domain, recordType)
        ? {
            title: 'Authoritative DNS servers refused the query',
            description:
              'The nameservers this domain is delegated to refuse to answer for it. Its DNS zone is probably not set up there.',
            retryable: false,
          }
        : {
            title: 'Authoritative DNS servers did not answer',
            description:
              'Every available authoritative nameserver failed or returned a retryable DNS error. Please try again shortly.',
            retryable: true,
          },
      {
        cause: new Error(
          `All nameservers failed for ${domain} ${recordType}: ${failedNameservers.join('; ')}`,
        ),
      },
    );
  }

  // Throws when a referral cannot be followed, so the caller can try the next
  // sibling. `askedType` is the type the packet answers: recordType, or the
  // probe's for a shared referral or NXDOMAIN.
  private async resolveAcceptedResponse({
    packet,
    protocol,
    candidate,
    domain,
    recordType,
    askedType,
    wantName,
    zone,
    trace,
    walk,
  }: {
    packet: Packet;
    protocol: DnsResponse['protocol'];
    candidate: string;
    domain: string;
    recordType: RecordType;
    askedType: RecordType;
    wantName: string;
    zone: string;
    trace: string[];
    walk: Walk;
  }): Promise<WalkResult> {
    // Only records the queried name owns (any type, e.g. a CNAME) make an
    // answer terminal; one of only unrelated records (glue a quirky server
    // promoted) is not an empty answer and goes on to the referral handling.
    // Names compare caseless, or a zone echoing another case reads as unsigned.
    if (
      packet.answers?.some(
        (answer) => toCanonicalDnsName(answer.name) === wantName,
      )
    ) {
      const filteredAnswers = packet.answers.filter(
        (answer) =>
          toCanonicalDnsName(answer.name) === wantName &&
          answer.type === recordType,
      ) as RawAnswer[];

      const coveringRrsigs = packet.answers
        .filter(
          (answer): answer is Extract<Answer, { type: 'RRSIG' }> =>
            answer.type === 'RRSIG' &&
            toCanonicalDnsName(answer.name) === wantName &&
            answer.data.typeCovered === recordType,
        )
        .map((sig) => sig.data);

      return {
        answers: filteredAnswers,
        // The name owns a record, so it exists: an NXDOMAIN here describes
        // the end of a CNAME/DNAME chain (RFC 6604), not the queried name.
        rcode: packet.rcode === 'NXDOMAIN' ? 'NOERROR' : packet.rcode,
        zone,
        trace: [
          ...trace,
          `${recordType} ${domain} @ ${candidate} (${protocol}) -> answer: ${filteredAnswers.map(this.formatRecord).join(', ')}`,
        ],
        coveringRrsigs,
      };
    }

    // Final authoritative denials:
    // - From an SOA owner at or below this cut that holds the name (not a lame
    //   server's), but not the child's DS denial (SOA at the name; DS lives in
    //   the parent), even via a parent hosting it.
    // - An NXDOMAIN without SOA; a NODATA without SOA is not final.
    // - Others follow their NS, are rejected as a loop so a sibling is tried,
    //   or end empty.
    const soa = packet.authorities?.find((answer) => answer.type === 'SOA');
    const soaZone = soa && toCanonicalDnsName(soa.name);
    const cut = toCanonicalDnsName(zone);

    if (
      (packet as DecodedPacket).flag_aa &&
      (soaZone === undefined
        ? packet.rcode === 'NXDOMAIN'
        : (!cut || isInBailiwick(soaZone, cut)) &&
          (!soaZone || isInBailiwick(wantName, soaZone)) &&
          !(recordType === 'DS' && soaZone === wantName))
    ) {
      return { answers: [], trace, rcode: packet.rcode, zone };
    }

    // Only in-bailiwick NS steer the walk, not an upward referral (a lame
    // server pointing at the root) or a foreign zone's NS and glue. Unchecked,
    // a referral would let a delegated zone's owner aim the walk at loopback or
    // RFC 1918 addresses (SSRF).
    const redirects = [
      ...(packet.authorities || []),
      ...(packet.additionals || []),
    ];

    const nsRedirects = redirects.filter(
      (answer): answer is StringAnswer =>
        answer.type === 'NS' &&
        isInBailiwick(wantName, toCanonicalDnsName(answer.name)),
    );

    if (nsRedirects.length) {
      const currentZone = toCanonicalDnsName(zone);
      const nextZone = toCanonicalDnsName(nsRedirects[0].name);

      // A referral must descend: repeating a cut, even with other servers, or
      // going up cannot resolve the query.
      if (currentZone && !nextZone.endsWith(`.${currentZone}`)) {
        throw new Error(`DNS referral loop detected: ${zone} -> ${nextZone}`);
      }

      if (isOwnZone(domain, nextZone)) {
        walk.delegations.addReferral(
          domain,
          nextZone,
          nsRedirects
            .filter((ns) => toCanonicalDnsName(ns.name) === nextZone)
            .map((ns) => ns.data),
        );
      }

      // Glue counts only for a delegated NS host and a public IP, the SSRF
      // boundary: whoever can inject glue already controls the zone it steers.
      // Out-of-bailiwick glue counts, or bootstrapping goes circular: com's
      // root glue is a.gtld-servers.net; most zones use third-party DNS.
      const delegatedNsNames = new Set(
        nsRedirects.map((r) => toCanonicalDnsName(r.data)),
      );

      const aRedirects = redirects.filter(
        (redirect): redirect is StringAnswer =>
          redirect.type === 'A' &&
          delegatedNsNames.has(toCanonicalDnsName(redirect.name)) &&
          isPublicIp(redirect.data),
      );

      for (const glue of aRedirects)
        walk.delegations.addAddress(glue.name, glue.data);

      if (aRedirects.length) {
        // Four, as for the root and NS lookups: each costs 2s, up to 7s with
        // the plain-DNS retry and TCP, and the glue is attacker-influenced.
        // Deduped first, so NS hosts on one failing IP can't crowd out others.
        const addresses = [
          ...new Set(aRedirects.map((redirect) => redirect.data)),
        ].slice(0, 4);

        const delegation = this.cacheDelegation(
          nsRedirects[0].name,
          domain,
          addresses,
        );

        try {
          return await this.fetchRecordsRaw({
            domain,
            recordType,
            nameservers: addresses,
            zone: nextZone,
            trace: [
              ...trace,
              `${askedType} ${domain} @ ${candidate} (${protocol}) -> redirect to ${aRedirects.map((r) => r.data).join(', ')}`,
            ],
            walk: walk.descend(),
          });
        } catch (error) {
          // A timed-out walk only finishes sent requests: it keeps this entry
          // for the page's other walks and tries nothing more.
          if (walk.timedOut) throw error;

          // Glue failing here or deeper falls back to the cut's NS names:
          // - Sent glue is skipped so the fallback never caches it; the walk
          //   may have sent it the probe, its own question or both.
          // - Glue may cover only some NS (whu.edu glues one dead server).
          // - Names without glue, or with some left unsent by the four-address
          //   cap, the request cap or the deadline, go first; the rest last in
          //   case their glue is stale.
          // - Re-asking this cut's other servers and re-resolving fully sent
          //   names costs one more retry budget per zone when a provider's own
          //   zone sits on the same dead hosts.
          // - Checking what sent glue answered, and skipping servers that timed
          //   out under another name, would narrow that.
          const sent = walk.filterQueried(
            domain,
            [recordType, PROBE_TYPE],
            addresses,
          );

          // Grouped once per name: the referral can repeat thousands of glue
          // records.
          const spent = new Set(
            [...Map.groupBy(aRedirects, (r) => toCanonicalDnsName(r.name))]
              .filter(([, glue]) => glue.every((r) => sent.includes(r.data)))
              .map(([name]) => name),
          );

          const isSpent = (ns: StringAnswer) =>
            spent.has(toCanonicalDnsName(ns.data));

          // In-zone names need the zone's own servers; another owner's NS
          // would become the zone the fallback caches under.
          const fallbackNs = nsRedirects
            .filter(
              (ns) =>
                toCanonicalDnsName(ns.name) === nextZone &&
                !isInBailiwick(toCanonicalDnsName(ns.data), nextZone),
            )
            .sort((a, b) => Number(isSpent(a)) - Number(isSpent(b)));

          // Drop this referral's own entry so the fallback can replace it.
          delegation.release();
          if (!fallbackNs.length) throw error;

          return this.followReferralViaNsLookup({
            nsRedirects: fallbackNs,
            failed: sent,
            domain,
            recordType,
            askedType,
            candidate,
            protocol,
            trace: [
              ...trace,
              `${recordType} ${domain} -> glue for ${nextZone}${sent.length ? ` (${sent.join(', ')})` : ''} failed (${describeError(error)}), resolving NS names instead`,
            ],
            walk,
          });
        }
      }

      // No usable glue: resolve the delegated NS hostnames ourselves.
      return this.followReferralViaNsLookup({
        nsRedirects,
        domain,
        recordType,
        askedType,
        candidate,
        protocol,
        trace,
        walk,
      });
    }

    return { answers: [], trace, rcode: packet.rcode, zone };
  }

  // Follows a referral without glue, or whose glue failed, through its NS
  // names' public IPs, minus the `failed` glue, which the fallback must not
  // cache. Throws when that fails, so the caller can try the next sibling.
  private async followReferralViaNsLookup({
    nsRedirects,
    failed = [],
    domain,
    recordType,
    askedType,
    candidate,
    protocol,
    trace,
    walk,
  }: {
    nsRedirects: StringAnswer[];
    failed?: string[];
    domain: string;
    recordType: RecordType;
    askedType: RecordType;
    candidate: string;
    protocol: DnsResponse['protocol'];
    trace: string[];
    walk: Walk;
  }): Promise<WalkResult> {
    const zone = toCanonicalDnsName(nsRedirects[0].name);
    const subTrace: string[] = [];

    // Concurrent, first usable wins: serially or awaited jointly, a dead
    // sibling would stall the walk for its whole retry budget. Each lookup
    // records its addresses before resolving, so siblings as fast as the
    // winner are already collected as fallbacks.
    const resolvedSets: string[][] = [];

    const lookups = nsRedirects.slice(0, 4).map(async (ns) => {
      try {
        const resolved = await this.fetchRecordsRaw({
          domain: ns.data,
          recordType: 'A',
          walk: walk.forkNsLookup(ns.data),
        });

        subTrace.push(...resolved.trace);

        // A records only, so each formats to its IP. The zone's owner sets
        // them, so only public ones count.
        const addresses = resolved.answers
          .map((a) => this.formatRecord(a))
          .filter(isPublicIp);

        for (const address of addresses)
          walk.delegations.addAddress(ns.data, address);

        const ips = addresses.filter((ip) => !failed.includes(ip));

        if (!ips.length) throw new Error(`no usable address (${ns.data})`);

        resolvedSets.push(ips);
        return ips;
      } catch (error) {
        subTrace.push(`A ${ns.data} -> failed: ${describeError(error)}`);
        throw error;
      }
    });

    try {
      await Promise.any(lookups);
    } catch (error) {
      const reasons = (error as AggregateError).errors.map(describeError);
      throw new Error(`Bad redirects for ${domain}: ${reasons.join('; ')}`);
    }

    const tried = [...new Set(resolvedSets.flat())].slice(0, 4);

    const delegation = this.cacheDelegation(nsRedirects[0].name, domain, tried);

    const redirectTrace = [
      ...trace,
      `${askedType} ${domain} @ ${candidate} (${protocol}) -> redirect to ${nsRedirects.map((r) => r.data).join(', ')}`,
      ...subTrace,
    ];

    const seenSubTrace = subTrace.length;

    try {
      return await this.fetchRecordsRaw({
        domain,
        recordType,
        nameservers: tried,
        zone,
        trace: redirectTrace,
        walk: walk.descend(),
      });
    } catch (error) {
      // Retry once with addresses outside the failed first attempt's, once the
      // straggling siblings settle (bounded by the request budget, not the
      // deadline): the race only avoided stalling. They replace the cache entry
      // only while this referral still owns it.
      await Promise.allSettled(lookups);

      // A timed-out walk only finishes sent requests: its cached address may
      // never have been asked, so it stays.
      if (walk.timedOut) throw error;

      const late = [...new Set(resolvedSets.flat())]
        .filter((ip) => !tried.includes(ip))
        .slice(0, 4);

      if (!late.length) throw error;

      delegation.replace(late);

      // The deadline or request cap can stop the walk before every address
      // is queried; only the queried ones failed.
      const queried = walk.filterQueried(
        domain,
        [recordType, PROBE_TYPE],
        tried,
      );

      return this.fetchRecordsRaw({
        domain,
        recordType,
        nameservers: late,
        zone,
        trace: [
          ...redirectTrace,
          ...subTrace.slice(seenSubTrace),
          `${recordType} ${domain} -> nameservers${queried.length ? ` ${queried.join(', ')}` : ''} failed (${describeError(error)}), retrying with late sibling nameservers: ${late.join(', ')}`,
        ],
        walk: walk.descend(),
      });
    }
  }

  // Structured rdata for callers like DNSSEC: owned answers, the rcode
  // (NXDOMAIN apart from NODATA), the cut whose servers answered and, with
  // dnssecOk, the covering RRSIGs.
  public async resolveAnswers(
    domain: string,
    recordType: RecordType,
  ): Promise<WalkResult> {
    const timeoutMs = this.options.timeoutMs ?? WALK_TIMEOUT_MS;

    return WalkContext.run<DnsResponse, WalkResult>(
      (walk) => this.fetchRecordsRaw({ domain, recordType, walk }),
      this.options.fallbackDeadlineMs,
      {
        ms: timeoutMs,
        error: () =>
          new UserFacingError(
            {
              title: 'Authoritative DNS servers did not answer in time',
              description:
                'The nameservers for this record type took too long to answer. Please try again shortly.',
              retryable: true,
            },
            {
              cause: new Error(
                `Walk for ${domain} ${recordType} timed out after ${timeoutMs}ms`,
              ),
            },
          ),
      },
    );
  }

  public async resolveRecordType(
    domain: string,
    recordType: RecordType,
  ): Promise<ResolverResponse> {
    const { answers, trace } = await this.resolveAnswers(domain, recordType);

    const records: RawRecord[] = answers.map((answer) => ({
      name: answer.name,
      type: answer.type,
      TTL: 'ttl' in answer ? answer.ttl || 0 : 0,
      data: this.formatRecord(answer),
    }));

    return { records, trace };
  }
}
