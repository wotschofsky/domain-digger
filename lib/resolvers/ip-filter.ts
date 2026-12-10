import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();

// IPv4 reserved / non-routable ranges
blocked.addSubnet('0.0.0.0', 8); // "this network"
blocked.addSubnet('10.0.0.0', 8); // private
blocked.addSubnet('100.64.0.0', 10); // carrier-grade NAT (RFC 6598)
blocked.addSubnet('127.0.0.0', 8); // loopback
blocked.addSubnet('169.254.0.0', 16); // link-local
blocked.addSubnet('172.16.0.0', 12); // private
blocked.addSubnet('192.0.0.0', 24); // IETF protocol assignments
blocked.addSubnet('192.0.2.0', 24); // TEST-NET-1 (documentation)
blocked.addSubnet('192.168.0.0', 16); // private
blocked.addSubnet('198.18.0.0', 15); // benchmarking
blocked.addSubnet('198.51.100.0', 24); // TEST-NET-2 (documentation)
blocked.addSubnet('203.0.113.0', 24); // TEST-NET-3 (documentation)
blocked.addSubnet('224.0.0.0', 4); // multicast
blocked.addSubnet('240.0.0.0', 4); // reserved (incl. 255.255.255.255 broadcast)

// IPv6 reserved / non-routable ranges
blocked.addAddress('::', 'ipv6'); // unspecified
blocked.addAddress('::1', 'ipv6'); // loopback
blocked.addSubnet('64:ff9b::', 96, 'ipv6'); // well-known NAT64
blocked.addSubnet('100::', 64, 'ipv6'); // discard prefix
blocked.addSubnet('2001:db8::', 32, 'ipv6'); // documentation
blocked.addSubnet('fc00::', 7, 'ipv6'); // unique-local
blocked.addSubnet('fe80::', 10, 'ipv6'); // link-local
blocked.addSubnet('ff00::', 8, 'ipv6'); // multicast

/**
 * True only for a valid IP outside the ranges blocked above. The authoritative
 * resolver drops nameserver addresses from a referral (glue or a resolved NS
 * name) that fail it, so an attacker-controlled referral cannot point it there.
 */
export const isPublicIp = (ip: string): boolean => {
  const version = isIP(ip);
  if (!version) return false;
  if (version === 4) return !blocked.check(ip, 'ipv4');

  // The ipv6 check also matches IPv4-mapped addresses (::ffff:10.0.0.1)
  // against the IPv4 ranges; the ipv4 check never matches an IPv6 address.
  return !blocked.check(ip, 'ipv6') && !blocked.check(ip, 'ipv4');
};
