import type { RdapDomain, RdapEntity } from './rdap';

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
