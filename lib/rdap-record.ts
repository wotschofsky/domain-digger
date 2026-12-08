import type { RdapDomain, RdapEntity } from './rdap';

export type RdapContact = {
  // "Registrar", "Registrar abuse contact", "Registrant, technical".
  role: string;
  name: string;
  // Empty when it only repeats the name.
  organization: string;
  ianaId: string;
  address: string;
  phone: string;
  email: string;
};

// What the WHOIS page shows of a registry's RDAP answer. Members without a
// value, redacted contacts among them, are left out.
export type RdapRecord = {
  name: string;
  registryId: string;
  events: { label: string; date: string }[];
  contacts: RdapContact[];
  statuses: { name: string; description: string | null }[];
  nameservers: string[];
  delegation: 'signedDelegation' | 'unsigned' | null;
  dsRecords: NonNullable<NonNullable<RdapDomain['secureDNS']>['dsData']>;
};

// Says when the registry's database was exported, nothing about the domain.
const DATABASE_EVENT = 'last update of RDAP database';

// Listed first and in this order; other events keep the registry's name.
const EVENT_LABELS = new Map([
  ['registration', 'Registered'],
  ['expiration', 'Expires'],
  ['last changed', 'Last changed'],
]);

const PROHIBITED_ACTIONS = new Map([
  ['delete', 'deletion of the domain'],
  ['renew', 'renewal of the domain'],
  ['transfer', 'transfers to another registrar'],
  ['update', 'changes to the domain'],
]);

// After RFC 9083 §10.2.2 and ICANN's EPP status codes.
const STATUS_DESCRIPTIONS = new Map([
  ['active', 'In use and published in the DNS.'],
  ['inactive', 'Not in use. Without name servers it does not resolve.'],
  ['locked', 'Changes to the domain are blocked.'],
  ['pending transfer', 'A transfer to another registrar is in progress.'],
  ['pending delete', 'Scheduled for deletion from the registry.'],
  ['pending restore', 'A restore from the redemption period is in progress.'],
  [
    'redemption period',
    'Deleted by the registrar. It can still be restored for a limited time.',
  ],
  [
    'add period',
    'Recently registered. The registrar may still delete it for a refund.',
  ],
  [
    'auto renew period',
    'Renewed automatically. The registrar may still delete it for a refund.',
  ],
  [
    'renew period',
    'Recently renewed. The registrar may still delete it for a refund.',
  ],
  [
    'transfer period',
    'Recently transferred. The registrar may still delete it for a refund.',
  ],
]);

const capitalize = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1);

// Registries send strings, numbers, null and, for structured jCard
// properties such as adr, nested lists of strings.
const text = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(', ');
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
};

const property = (entity: RdapEntity, name: string) =>
  entity.vcardArray?.[1].find(([property]) => property === name);

// Some ccTLD registries (.ch, .li) name an entity by its organization only.
export const entityName = (entity: RdapEntity) =>
  text(property(entity, 'fn')?.[3]) || text(property(entity, 'org')?.[3]);

export const delegationState = ({ secureDNS }: RdapDomain) => {
  if (typeof secureDNS?.delegationSigned !== 'boolean') return null;
  // The wording gTLD WHOIS answers use.
  return secureDNS.delegationSigned ? 'signedDelegation' : 'unsigned';
};

// "client" statuses are set by the registrar, "server" ones by the registry.
// Some registries send the EPP spelling (clientHold) instead of RDAP's.
export const describeStatus = (status: string): string | null => {
  const name = status.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const [, party, restriction] = /^(client|server) (.+)$/.exec(name) ?? [];
  if (!party) return STATUS_DESCRIPTIONS.get(name) ?? null;

  const who = party === 'client' ? 'registrar' : 'registry';
  if (restriction === 'hold') {
    return `The ${who} has taken the domain out of the DNS, so it does not resolve.`;
  }
  const action = PROHIBITED_ACTIONS.get(
    restriction.replace(/ prohibited$/, ''),
  );
  return action ? `The ${who} blocks ${action}.` : null;
};

const readDetails = (entity: RdapEntity): Omit<RdapContact, 'role'> => {
  const name = entityName(entity);
  const organization = text(property(entity, 'org')?.[3]);
  const address = property(entity, 'adr');

  return {
    name,
    organization: organization === name ? '' : organization,
    ianaId: text(
      entity.publicIds?.find(({ type }) => type === 'IANA Registrar ID')
        ?.identifier,
    ),
    // The country may only be given as a parameter (RFC 7095 §3.3.1.3).
    address: text([address?.[3], address?.[1].cc]),
    phone: text(property(entity, 'tel')?.[3]).replace(/^tel:/, ''),
    email: text(property(entity, 'email')?.[3]),
  };
};

// An entity's own contacts, such as a registrar's abuse desk, follow it.
const readContacts = (
  entities: RdapEntity[] = [],
  parent?: string,
): RdapContact[] =>
  entities.flatMap((entity) => {
    const roles = (entity.roles ?? []).join(', ');
    const role = parent
      ? [parent, roles, 'contact'].filter(Boolean).join(' ')
      : capitalize(roles || 'contact');
    const details = readDetails(entity);

    return [
      ...(Object.values(details).some(Boolean) ? [{ role, ...details }] : []),
      ...readContacts(entity.entities, role),
    ];
  });

const eventRank = (action: string) => {
  const rank = [...EVENT_LABELS.keys()].indexOf(action);
  return rank === -1 ? EVENT_LABELS.size : rank;
};

export const readRdapDomain = (domain: RdapDomain): RdapRecord => ({
  name: text(domain.ldhName).toLowerCase(),
  registryId: text(domain.handle),
  events: (domain.events ?? [])
    .filter(
      ({ eventAction, eventDate }) =>
        eventAction !== DATABASE_EVENT && text(eventDate),
    )
    .toSorted((a, b) => eventRank(a.eventAction) - eventRank(b.eventAction))
    .map(({ eventAction, eventDate }) => ({
      label: EVENT_LABELS.get(eventAction) ?? capitalize(eventAction),
      date: eventDate,
    })),
  contacts: readContacts(domain.entities),
  statuses: (domain.status ?? []).map((name) => ({
    name,
    description: describeStatus(name),
  })),
  nameservers: (domain.nameservers ?? [])
    .map(({ ldhName }) => text(ldhName).toLowerCase())
    .filter(Boolean),
  delegation: delegationState(domain),
  dsRecords: domain.secureDNS?.dsData ?? [],
});
