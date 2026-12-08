import type { RdapDomain, RdapEntity } from './rdap';

type Line = [label: string, value: unknown];

// The labels gTLD WHOIS answers use; other events keep the registry's name.
const EVENT_LABELS = new Map([
  ['registration', 'Creation Date'],
  ['last changed', 'Updated Date'],
  ['expiration', 'Registry Expiry Date'],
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

const contactLines = (label: string, entity: RdapEntity): Line[] => {
  const name = entityName(entity);
  const organization = text(property(entity, 'org')?.[3]);
  const address = property(entity, 'adr');

  return [
    [label, name],
    [`${label} Organization`, organization === name ? '' : organization],
    [
      `${label} IANA ID`,
      entity.publicIds?.find(({ type }) => type === 'IANA Registrar ID')
        ?.identifier,
    ],
    // The country may only be given as a parameter (RFC 7095 §3.3.1.3).
    [`${label} Address`, [address?.[3], address?.[1].cc]],
    [`${label} Phone`, text(property(entity, 'tel')?.[3]).replace(/^tel:/, '')],
    [`${label} Email`, property(entity, 'email')?.[3]],
    ...entityLines(entity.entities, (role) => `${label} ${role} Contact`),
  ];
};

// An entity with several roles is listed once per role, as in WHOIS answers.
const entityLines = (
  entities: RdapEntity[] = [],
  label: (role: string) => string,
): Line[] =>
  entities.flatMap((entity) =>
    (entity.roles ?? []).flatMap((role) =>
      contactLines(label(capitalize(role)), entity),
    ),
  );

// The registry's answer as the "Label: value" lines of a WHOIS answer.
// Members without a value, redacted contacts among them, are left out.
export const rdapToText = (domain: RdapDomain): string => {
  const lines: Line[] = [
    ['Domain Name', domain.ldhName],
    ['Registry Domain ID', domain.handle],
    ...(domain.events ?? []).map(({ eventAction, eventDate }): Line => [
      EVENT_LABELS.get(eventAction) ?? capitalize(eventAction),
      eventDate,
    ]),
    ...entityLines(domain.entities, (role) => role),
    ...(domain.status ?? []).map((status): Line => ['Domain Status', status]),
    ...(domain.nameservers ?? []).map(({ ldhName }): Line => [
      'Name Server',
      ldhName,
    ]),
    ['DNSSEC', delegationState(domain)],
    ...(domain.secureDNS?.dsData ?? []).map((ds): Line => [
      'DNSSEC DS Data',
      `${ds.keyTag} ${ds.algorithm} ${ds.digestType} ${ds.digest}`,
    ]),
  ];

  return lines
    .map(([label, value]) => [label, text(value)])
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n');
};
