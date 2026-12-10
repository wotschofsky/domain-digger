import type { FC, ReactNode } from 'react';

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

import { getAlgorithmName, getDigestName } from '@/lib/dnssec/algorithms';
import { type RdapContact, type RdapRecord, toDay } from '@/lib/rdap-record';
import { formatRelativeTime } from '@/lib/relative-time';
import { isValidDomain } from '@/lib/utils';

import { DomainLink } from '../../../../_components/domain-link';

type RowProps = {
  label: string;
  children: ReactNode;
};

const Row: FC<RowProps> = ({ label, children }) => (
  <TableRow className="block hover:bg-transparent sm:table-row">
    <TableCell className="block border-b-0 pt-4 pb-0 font-bold sm:table-cell sm:w-0 sm:min-w-[20%] sm:border-b sm:py-2 sm:pr-12 sm:align-top sm:font-normal">
      {label}
    </TableCell>
    <TableCell className="block pt-1 pb-4 pl-2 break-words whitespace-normal sm:table-cell sm:py-2 sm:pl-4">
      {children}
    </TableCell>
  </TableRow>
);

type NoteProps = {
  children: ReactNode;
};

const Note: FC<NoteProps> = ({ children }) => (
  <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
    {children}
  </span>
);

type EventRowProps = RdapRecord['events'][number] & { now: Date };

const EventRow: FC<EventRowProps> = ({ label, date, now }) => {
  const day = toDay(date);
  // Still the registry's answer, so a date toDay reads no day from is shown.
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

type ContactRowProps = {
  contact: RdapContact;
};

const ContactRow: FC<ContactRowProps> = ({ contact }) => {
  const [first, ...rest] = [
    contact.name,
    contact.organization,
    contact.ianaId && `IANA ID ${contact.ianaId}`,
    contact.address,
    contact.phone,
    contact.email,
    contact.contactUri,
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
        <div className="mt-14 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-xl font-semibold tracking-tight break-all sm:text-2xl">
            {server}
          </h2>
          {raw && (
            <CollapsibleTrigger className="cursor-pointer text-sm text-zinc-500 underline decoration-dotted underline-offset-4 dark:text-zinc-400">
              View Raw Response
            </CollapsibleTrigger>
          )}
        </div>

        {raw && (
          <CollapsibleContent>
            <pre className="max-h-[32rem] overflow-auto rounded border border-zinc-300 bg-zinc-200 p-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-800">
              {raw}
            </pre>
          </CollapsibleContent>
        )}
      </Collapsible>

      <Table>
        <TableHeader className="hidden sm:table-header-group">
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-0">Field</TableHead>
            <TableHead className="pr-0">Value</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {record.name && (
            <Row label="Domain">
              {record.name}
              {record.registryId && (
                <Note>Registry ID {record.registryId}</Note>
              )}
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
              <ul className="space-y-2">
                {record.statuses.map(({ name, description }) => (
                  <li key={name}>
                    {name}
                    {description && <Note>{description}</Note>}
                  </li>
                ))}
              </ul>
            </Row>
          )}

          {record.nameservers.length > 0 && (
            <Row label="Name servers">
              <ul>
                {record.nameservers.map((nameserver) => (
                  <li key={nameserver}>
                    {isValidDomain(nameserver) ? (
                      <DomainLink domain={nameserver} />
                    ) : (
                      nameserver
                    )}
                  </li>
                ))}
              </ul>
            </Row>
          )}

          {record.delegation && (
            <Row label="DNSSEC">
              {record.delegation === 'signedDelegation' ? 'Signed' : 'Unsigned'}
              {record.dsRecords.map((ds) => (
                <Note key={`${ds.keyTag}-${ds.digest}`}>
                  DS key tag <span className="font-mono">{ds.keyTag}</span> ·{' '}
                  {getAlgorithmName(ds.algorithm)} ·{' '}
                  {getDigestName(ds.digestType)}
                </Note>
              ))}
            </Row>
          )}
        </TableBody>
      </Table>
    </>
  );
};
