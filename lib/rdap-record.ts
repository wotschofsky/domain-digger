// Only objectClassName is checked: the rest is untrusted JSON, so every read
// below checks the type it gets and a malformed member reads as empty.
type RdapDomain = { objectClassName: 'domain'; [member: string]: unknown };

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
  // A web form or address a registry publishes in place of a redacted email
  // (RFC 8605 §2.1).
  contactUri: string;
};

// Says when the registry's database was exported, nothing about the domain.
const DATABASE_EVENT = 'last update of RDAP database';

// Listed first and in this order; other events keep the registry's name,
// capitalized.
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

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toList = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const listObjects = (value: unknown) => toList(value).filter(isObject);

// Errors arrive as a 200 with an error object from some servers.
export const isRdapDomain = (body: unknown): body is RdapDomain =>
  isObject(body) && body.objectClassName === 'domain';

// The registry's own day, which leads an RFC 3339 timestamp and which
// converting to UTC can move by one. Null without a leading day that exists:
// JavaScript would read "0" as a day in 2000 and roll February 31 into March.
export const toDay = (timestamp: string) => {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(timestamp)?.[0];
  if (!day || isNaN(new Date(timestamp).getTime())) return null;

  return new Date(day).toISOString().startsWith(day) ? day : null;
};

// Registries also send numbers where a string belongs.
const toText = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';

// A structured jCard value lists components that can be lists themselves
// (RFC 7095 §3.3.1.3). Deeper nesting is not walked.
const joinText = (...values: unknown[]) =>
  values.flat(2).map(toText).filter(Boolean).join(', ');

const capitalize = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1);

// A jCard is ['vcard', [[name, parameters, type, value], ...]].
const findProperty = (entity: Record<string, unknown>, name: string) => {
  const [, properties] = toList(entity.vcardArray);
  const property = toList(properties).find(
    (property) => toList(property)[0] === name,
  );

  return toList(property);
};

const readProperty = (entity: Record<string, unknown>, name: string) =>
  findProperty(entity, name)[3];

// ORG is structured and leads with the name (RFC 6350 §6.6.4).
const readOrganization = (entity: Record<string, unknown>) => {
  const organization = readProperty(entity, 'org');

  return toText(Array.isArray(organization) ? organization[0] : organization);
};

// Some ccTLD registries (.ch, .li) name an entity by its organization only.
const readName = (entity: Record<string, unknown>) =>
  toText(readProperty(entity, 'fn')) || readOrganization(entity);

// A registry may send only the Unicode form of a name.
const readHostname = ({ ldhName, unicodeName }: Record<string, unknown>) =>
  toText(ldhName).toLowerCase() || toText(unicodeName);

const readRoles = (entity: Record<string, unknown>) =>
  joinText(toList(entity.roles));

const readContact = (
  entity: Record<string, unknown>,
  role: string,
): RdapContact => {
  const name = readName(entity);
  const organization = readOrganization(entity);
  const [, addressParameters, , address] = findProperty(entity, 'adr');
  const { label, cc } = isObject(addressParameters) ? addressParameters : {};
  const labelLines = typeof label === 'string' ? label.split('\n') : [];
  const registrarId = listObjects(entity.publicIds).find(
    ({ type }) => type === 'IANA Registrar ID',
  );

  return {
    role,
    name,
    organization: organization === name ? '' : organization,
    ianaId: toText(registrarId?.identifier),
    // A label is the whole address, so it goes before components that may be
    // empty or partial. The country can come only as a parameter
    // (RFC 9083 appendix C, RFC 8605 §3.1).
    address: joinText(joinText(labelLines) ? labelLines : address, cc),
    phone: toText(readProperty(entity, 'tel')).replace(/^tel:/, ''),
    email: toText(readProperty(entity, 'email')),
    contactUri: toText(readProperty(entity, 'contact-uri')),
  };
};

const rankEvent = (action: string) => {
  const rank = [...EVENT_LABELS.keys()].indexOf(action);

  return rank === -1 ? EVENT_LABELS.size : rank;
};

// "client" statuses are set by the registrar, "server" ones by the registry.
// Some registries send the EPP spelling (clientHold) instead of RDAP's.
const describeStatus = (status: string): string | null => {
  const name = status.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const [, party, hold, prohibited] =
    /^(client|server) (?:(hold)|(.+) prohibited)$/.exec(name) ?? [];

  if (!party) return STATUS_DESCRIPTIONS.get(name) ?? null;

  const who = party === 'client' ? 'registrar' : 'registry';

  if (hold) {
    return `The ${who} has taken the domain out of the DNS, so it does not resolve.`;
  }

  const action = PROHIBITED_ACTIONS.get(prohibited);

  return action ? `The ${who} blocks ${action}.` : null;
};

// A registry's RDAP answer about a domain. What it gives no value for,
// redacted contacts among them, reads as empty.
export class RdapRecord {
  constructor(private readonly domain: RdapDomain) {}

  private get secureDns() {
    return isObject(this.domain.secureDNS) ? this.domain.secureDNS : {};
  }

  get name() {
    return readHostname(this.domain);
  }

  get registryId() {
    return toText(this.domain.handle);
  }

  get events() {
    return listObjects(this.domain.events)
      .map((event) => ({
        action: toText(event.eventAction),
        date: toText(event.eventDate),
      }))
      .filter(({ action, date }) => action && action !== DATABASE_EVENT && date)
      .toSorted((a, b) => rankEvent(a.action) - rankEvent(b.action))
      .map(({ action, date }) => ({
        label: EVENT_LABELS.get(action) ?? capitalize(action),
        date,
      }));
  }

  get registeredAt() {
    const registration = listObjects(this.domain.events).find(
      ({ eventAction }) => eventAction === 'registration',
    );

    return toText(registration?.eventDate);
  }

  get registrar() {
    const registrar = listObjects(this.domain.entities).find(({ roles }) =>
      toList(roles).includes('registrar'),
    );

    return registrar ? readName(registrar) : '';
  }

  // An entity's own contacts, such as a registrar's abuse desk, follow it.
  // Contacts nested deeper than that are not walked.
  get contacts() {
    return listObjects(this.domain.entities)
      .flatMap((entity) => {
        const role = capitalize(readRoles(entity) || 'contact');

        return [
          readContact(entity, role),
          ...listObjects(entity.entities).map((contact) =>
            readContact(
              contact,
              [role, readRoles(contact), 'contact'].filter(Boolean).join(' '),
            ),
          ),
        ];
      })
      .filter((contact) =>
        Object.entries(contact).some(([key, value]) => key !== 'role' && value),
      );
  }

  get statuses() {
    return toList(this.domain.status)
      .map(toText)
      .filter(Boolean)
      .map((name) => ({ name, description: describeStatus(name) }));
  }

  get nameservers() {
    return listObjects(this.domain.nameservers)
      .map((nameserver) => readHostname(nameserver).replace(/\.$/, ''))
      .filter(Boolean);
  }

  get delegation() {
    const signed = this.secureDns.delegationSigned;

    // The wording gTLD WHOIS answers use.
    if (typeof signed === 'boolean') {
      return signed ? 'signedDelegation' : 'unsigned';
    }

    // The flag is optional: listed DS records sign the delegation without it.
    return this.dsRecords.length ? 'signedDelegation' : null;
  }

  get dsRecords() {
    return listObjects(this.secureDns.dsData).flatMap(
      ({ keyTag, algorithm, digestType, digest }) =>
        typeof keyTag === 'number' &&
        typeof algorithm === 'number' &&
        typeof digestType === 'number'
          ? [{ keyTag, algorithm, digestType, digest: toText(digest) }]
          : [],
    );
  }

  // The registry's answer as indented JSON. Empty for one nested so deep that
  // formatting it overflows the stack.
  get raw() {
    try {
      return JSON.stringify(this.domain, null, 2);
    } catch {
      return '';
    }
  }
}
