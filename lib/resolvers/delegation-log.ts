import { type RecordType, toCanonicalDnsName } from './base';

const REFUSAL_KEY = (domain: string, recordType: RecordType, address: string) =>
  `${toCanonicalDnsName(domain)} ${recordType} ${address}`;

const ZONE_KEY = (domain: string, zone: string) =>
  `${toCanonicalDnsName(domain)} ${zone}`;

const addToSet = (
  sets: Map<string, Set<string>>,
  key: string,
  values: string[],
): void => {
  const set = sets.get(key) ?? new Set();
  for (const value of values) set.add(value);

  sets.set(key, set);
};

// What one walk learned about the nameservers of the names it asked for, so
// that its failure can be told apart: refused by all of them, or anything less
// certain, such as a server that was skipped or never resolved.
export class DelegationLog {
  // The zone each queried name was last referred to in this walk.
  private readonly zones = new Map<string, string>();
  // NS names per queried name and zone, from every referral: parent servers may
  // disagree.
  private readonly hosts = new Map<string, Set<string>>();
  // Per NS name. IPv4 only: the resolver never asks a nameserver over IPv6, so
  // a retry could not reach one there either.
  private readonly addresses = new Map<string, Set<string>>();
  private readonly refusals = new Set<string>();

  addReferral(domain: string, zone: string, hosts: string[]): void {
    this.zones.set(toCanonicalDnsName(domain), zone);

    addToSet(this.hosts, ZONE_KEY(domain, zone), hosts.map(toCanonicalDnsName));
  }

  // A cached delegation has lost its NS names, so each address stands in for
  // one: the next referral may no longer list an address that failed here. It
  // may lack servers, so it is no referral and proves no refusal by itself.
  addCachedDelegation(domain: string, zone: string, addresses: string[]): void {
    addToSet(this.hosts, ZONE_KEY(domain, zone), addresses);
    for (const address of addresses) this.addAddress(address, address);
  }

  addAddress(host: string, address: string): void {
    addToSet(this.addresses, toCanonicalDnsName(host), [address]);
  }

  addRefusal(domain: string, recordType: RecordType, address: string): void {
    this.refusals.add(REFUSAL_KEY(domain, recordType, address));
  }

  everyNameserverRefused(domain: string, recordType: RecordType): boolean {
    const zone = this.zones.get(toCanonicalDnsName(domain));
    if (zone === undefined) return false;

    const hosts = this.hosts.get(ZONE_KEY(domain, zone)) ?? [];

    return [...hosts].every((host) => {
      const addresses = this.addresses.get(host);

      return (
        addresses !== undefined &&
        [...addresses].every((address) =>
          this.refusals.has(REFUSAL_KEY(domain, recordType, address)),
        )
      );
    });
  }
}
