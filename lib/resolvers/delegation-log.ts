import { getDomain } from 'tldts';

import { isInBailiwick, type RecordType, toCanonicalDnsName } from './base';

const REFUSAL_KEY = (domain: string, recordType: RecordType, address: string) =>
  `${toCanonicalDnsName(domain)} ${recordType} ${address}`;

// Whether `zone` belongs to the domain's owner. A root or registry server
// refusing says nothing about the domain, nor does one of a private suffix
// (uk.com, github.io, ...).
const isOwnZone = (domain: string, zone: string): boolean => {
  const registrable = getDomain(toCanonicalDnsName(domain), {
    allowPrivateDomains: true,
    validateHostname: false,
  });

  return registrable !== null && isInBailiwick(zone, registrable);
};

const addToSet = (
  sets: Map<string, Set<string>>,
  key: string,
  values: string[],
): void => {
  const set = sets.get(key) ?? new Set();
  for (const value of values) set.add(value);

  sets.set(key, set);
};

// What one walk learned about the nameservers it was referred to, so that its
// failure can be told apart: refused by all those of the name's own zone, or
// anything less certain, such as a server that was skipped or never resolved.
export class DelegationLog {
  // The own zone each queried name was last referred to in this walk.
  private readonly lastZones = new Map<string, string>();
  // NS names per zone, from every referral and whatever name it was for: parent
  // servers may disagree.
  private readonly hosts = new Map<string, Set<string>>();
  // Per NS name. IPv4 only: the resolver never asks a nameserver over IPv6, so
  // a retry could not reach one there either.
  private readonly addresses = new Map<string, Set<string>>();
  private readonly refusals = new Set<string>();
  // NS names whose address was looked up, and those where a lookup succeeded. A
  // name only in the former may have stale glue, whether its lookup failed or
  // still runs. One success is enough: a lookup inside another one can fail by
  // itself, for example as a circular dependency.
  private readonly startedLookups = new Set<string>();
  private readonly resolvedLookups = new Set<string>();

  // The walk follows a referral to `zone`.
  enterZone(domain: string, zone: string): void {
    if (isOwnZone(domain, zone))
      this.lastZones.set(toCanonicalDnsName(domain), zone);
  }

  // NS records of one referral, possibly of several zones.
  addNameservers(nameservers: { name: string; data: string }[]): void {
    for (const { name, data } of nameservers)
      addToSet(this.hosts, toCanonicalDnsName(name), [
        toCanonicalDnsName(data),
      ]);
  }

  // A cached delegation has lost its NS names, so each address stands in for
  // one: the next referral may no longer list an address that failed here. It
  // may lack servers, so it is no referral and proves no refusal by itself.
  addCachedDelegation(zone: string, addresses: string[]): void {
    for (const address of addresses) {
      // Not the bare address: an NS record may wrongly name one.
      const host = `cached ${address}`;
      addToSet(this.hosts, zone, [host]);
      this.addAddress(host, address);
    }
  }

  addAddress(host: string, address: string): void {
    addToSet(this.addresses, toCanonicalDnsName(host), [address]);
  }

  addRefusal(domain: string, recordType: RecordType, address: string): void {
    this.refusals.add(REFUSAL_KEY(domain, recordType, address));
  }

  startLookup(host: string): void {
    this.startedLookups.add(toCanonicalDnsName(host));
  }

  // The lookup succeeded, even if without addresses.
  resolveLookup(host: string, addresses: string[]): void {
    this.resolvedLookups.add(toCanonicalDnsName(host));
    for (const address of addresses) this.addAddress(host, address);
  }

  everyNameserverRefused(domain: string, recordType: RecordType): boolean {
    const name = toCanonicalDnsName(domain);
    const lastZone = this.lastZones.get(name);
    if (lastZone === undefined) return false;

    // Deeper zones of the name count too: a referral may list several zones,
    // and a walk whose cached servers failed may not be referred to them again.
    const hosts = [...this.hosts]
      .filter(
        ([zone]) => isInBailiwick(name, zone) && isInBailiwick(zone, lastZone),
      )
      .flatMap(([, zoneHosts]) => [...zoneHosts]);

    return hosts.every((host) => {
      const addresses = this.addresses.get(host);

      return (
        addresses !== undefined &&
        (this.resolvedLookups.has(host) || !this.startedLookups.has(host)) &&
        [...addresses].every((address) =>
          this.refusals.has(REFUSAL_KEY(domain, recordType, address)),
        )
      );
    });
  }
}
