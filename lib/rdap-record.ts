// Only objectClassName is checked: the rest is untrusted JSON, so every read
// below checks the type it gets and a malformed member reads as empty.
type RdapDomain = { objectClassName: 'domain'; [member: string]: unknown };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toList = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

// Errors arrive as a 200 with an error object from some servers.
export const isRdapDomain = (body: unknown): body is RdapDomain =>
  isObject(body) && body.objectClassName === 'domain';

// Registries also send numbers where a string belongs.
const toText = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';

// A jCard is ['vcard', [[name, parameters, type, value], ...]].
const readProperty = (entity: Record<string, unknown>, name: string) => {
  const [, properties] = toList(entity.vcardArray);

  const property = toList(properties).find(
    (property) => toList(property)[0] === name,
  );

  return toList(property)[3];
};

const findObject = (
  list: unknown,
  matches: (item: Record<string, unknown>) => boolean,
) => toList(list).filter(isObject).find(matches);

// A registry's RDAP answer about a domain. What it gives no value for reads
// as empty.
export class RdapRecord {
  constructor(private readonly domain: RdapDomain) {}

  get registeredAt() {
    const registration = findObject(
      this.domain.events,
      ({ eventAction }) => eventAction === 'registration',
    );

    // Not toText: Node reads a number such as 0 as a date in 2000.
    return typeof registration?.eventDate === 'string'
      ? registration.eventDate.trim()
      : '';
  }

  get registrar() {
    const registrar = findObject(this.domain.entities, ({ roles }) =>
      toList(roles).includes('registrar'),
    );

    if (!registrar) return '';

    // ORG is structured and leads with the name (RFC 6350 §6.6.4). Some ccTLD
    // registries (.ch, .li) name a registrar by it only.
    const organization = readProperty(registrar, 'org');

    return (
      toText(readProperty(registrar, 'fn')) ||
      toText(Array.isArray(organization) ? organization[0] : organization)
    );
  }

  get delegation() {
    const { secureDNS } = this.domain;
    const signed = isObject(secureDNS) ? secureDNS.delegationSigned : undefined;
    if (typeof signed !== 'boolean') return null;

    // The wording gTLD WHOIS answers use.
    return signed ? 'signedDelegation' : 'unsigned';
  }
}
