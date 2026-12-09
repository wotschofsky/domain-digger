import type { FC, ReactNode } from 'react';

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';

import { getAlgorithmName, getDigestName } from '@/lib/dnssec/algorithms';
import { type RdapContact, type RdapRecord, toDay } from '@/lib/rdap-record';
import { formatRelativeTime } from '@/lib/relative-time';

import { DomainLink } from '../../../../_components/domain-link';

type RowProps = {
  label: string;
  children: ReactNode;
};

const Row: FC<RowProps> = ({ label, children }) => (
  <div className="grid gap-x-8 gap-y-1 border-b border-zinc-950/5 py-4 last:border-b-0 sm:grid-cols-[12rem_1fr] dark:border-white/5">
    <dt className="text-zinc-500 dark:text-zinc-400">{label}</dt>
    <dd className="min-w-0 space-y-3 break-words">{children}</dd>
  </div>
);

const Note: FC<{ children: ReactNode }> = ({ children }) => (
  <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
    {children}
  </span>
);

type EventRowProps = RdapRecord['events'][number] & { now: Date };

const EventRow: FC<EventRowProps> = ({ label, date, now }) => {
  const day = toDay(date);
  // A date the registry formats in its own way is shown as sent.
  if (!day) return <Row label={label}>{date}</Row>;

  return (
    <Row label={label}>
      <time dateTime={date} className="tabular-nums">
        {day}
      </time>
      <Note>{formatRelativeTime(new Date(date), now)}</Note>
    </Row>
  );
};

const ContactRow: FC<{ contact: RdapContact }> = ({ contact }) => {
  const [first, ...rest] = [
    contact.name,
    contact.organization,
    contact.ianaId && `IANA ID ${contact.ianaId}`,
    contact.address,
    contact.phone,
    contact.email,
  ].filter(Boolean);

  return (
    <Row label={contact.role}>
      {first}
      {rest.map((detail) => (
        <Note key={detail}>{detail}</Note>
      ))}
    </Row>
  );
};

type RdapRecordViewProps = {
  server: string;
  record: RdapRecord;
  now: Date;
};

export const RdapRecordView: FC<RdapRecordViewProps> = ({
  server,
  record,
  now,
}) => {
  const { raw } = record;

  return (
    <>
      <Collapsible>
        <div className="mt-8 mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-2xl font-bold tracking-tight break-all sm:text-3xl">
            {server}
          </h2>
          {raw && (
            <CollapsibleTrigger className="cursor-pointer text-sm text-zinc-500 underline decoration-dotted underline-offset-4 dark:text-zinc-400">
              View raw RDAP response
            </CollapsibleTrigger>
          )}
        </div>

        {raw && (
          <CollapsibleContent>
            <pre className="mb-4 max-h-[32rem] overflow-auto rounded border border-zinc-300 bg-zinc-200 p-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-800">
              {raw}
            </pre>
          </CollapsibleContent>
        )}
      </Collapsible>

      <dl className="text-sm/6">
        {record.name && (
          <Row label="Domain">
            {record.name}
            {record.registryId && <Note>Registry ID {record.registryId}</Note>}
          </Row>
        )}

        {record.events.map((event) => (
          <EventRow key={event.label} {...event} now={now} />
        ))}

        {record.contacts.map((contact) => (
          <ContactRow key={contact.role} contact={contact} />
        ))}

        {record.statuses.length > 0 && (
          <Row label="Status">
            {record.statuses.map(({ name, description }) => (
              <div key={name}>
                {name}
                {description && <Note>{description}</Note>}
              </div>
            ))}
          </Row>
        )}

        {record.nameservers.length > 0 && (
          <Row label="Name servers">
            <ul>
              {record.nameservers.map((nameserver) => (
                <li key={nameserver}>
                  <DomainLink domain={nameserver.replace(/\.$/, '')} />
                </li>
              ))}
            </ul>
          </Row>
        )}

        {/* A DS record signs the delegation whether or not the flag is sent. */}
        {(record.delegation || record.dsRecords.length > 0) && (
          <Row label="DNSSEC">
            {record.delegation === 'unsigned' ? 'Unsigned' : 'Signed'}
            {record.dsRecords.map((ds) => (
              <Note key={`${ds.keyTag}-${ds.digest}`}>
                DS key tag <span className="font-mono">{ds.keyTag}</span> ·{' '}
                {getAlgorithmName(ds.algorithm)} ·{' '}
                {getDigestName(ds.digestType)}
              </Note>
            ))}
          </Row>
        )}
      </dl>
    </>
  );
};
