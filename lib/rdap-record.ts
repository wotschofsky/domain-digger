// Only the members the app reads; the parsed response keeps everything else.
type RdapEntity = {
  roles?: string[];
  vcardArray?: [
    'vcard',
    [
      name: string,
      params: Record<string, unknown>,
      type: string,
      value: unknown,
    ][],
  ];
};

type RdapDomain = {
  objectClassName: 'domain';
  events?: { eventAction: string; eventDate: string }[];
  entities?: RdapEntity[];
  secureDNS?: { delegationSigned?: boolean };
};

// Errors arrive as a 200 with an error object from some servers.
export const isRdapDomain = (body: unknown): body is RdapDomain =>
  typeof body === 'object' &&
  body !== null &&
  'objectClassName' in body &&
  body.objectClassName === 'domain';

// Registries also send numbers and null where a string belongs.
const toText = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';

const readProperty = (entity: RdapEntity, name: string) =>
  toText(entity.vcardArray?.[1].find(([property]) => property === name)?.[3]);

// A registry's RDAP answer about a domain. What it gives no value for reads
// as empty.
export class RdapRecord {
  constructor(private readonly domain: RdapDomain) {}

  get registeredAt() {
    const registration = this.domain.events?.find(
      ({ eventAction }) => eventAction === 'registration',
    );

    return toText(registration?.eventDate);
  }

  get registrar() {
    const registrar = this.domain.entities?.find(({ roles }) =>
      roles?.includes('registrar'),
    );

    if (!registrar) return '';
    // Some ccTLD registries (.ch, .li) name it by its organization only.
    return readProperty(registrar, 'fn') || readProperty(registrar, 'org');
  }

  get delegation() {
    const signed = this.domain.secureDNS?.delegationSigned;
    if (typeof signed !== 'boolean') return null;

    // The wording gTLD WHOIS answers use.
    return signed ? 'signedDelegation' : 'unsigned';
  }
}
