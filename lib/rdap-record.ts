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
const entityName = (entity: RdapEntity) =>
  text(property(entity, 'fn')?.[3]) || text(property(entity, 'org')?.[3]);

// What the app reads of a registry's RDAP answer about a domain. Members
// the registry gave no value for are empty.
export class RdapRecord {
  constructor(private readonly domain: RdapDomain) {}

  get registeredAt() {
    return text(
      this.domain.events?.find(
        ({ eventAction }) => eventAction === 'registration',
      )?.eventDate,
    );
  }

  get registrar() {
    const registrar = this.domain.entities?.find(({ roles }) =>
      roles?.includes('registrar'),
    );
    return registrar ? entityName(registrar) : '';
  }

  get delegation() {
    const signed = this.domain.secureDNS?.delegationSigned;
    if (typeof signed !== 'boolean') return null;
    // The wording gTLD WHOIS answers use.
    return signed ? 'signedDelegation' : 'unsigned';
  }
}
