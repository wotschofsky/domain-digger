'use client';

import { Label } from '@radix-ui/react-label';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { FC } from 'react';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { useAnalytics } from '@/lib/analytics';

export const SourceSelector: FC = () => {
  const { reportEvent } = useAnalytics();

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const onValueChange = (value: string) => {
    const current = new URLSearchParams(Array.from(searchParams.entries()));

    if (value === 'whois') {
      current.set('source', value);
    } else {
      current.delete('source');
    }

    const search = current.toString();
    router.push(search ? `${pathname}?${search}` : pathname);

    reportEvent('Source Selector: Change', { source: value });
  };

  return (
    <div className="w-full min-[450px]:max-w-52">
      <Label className="flex flex-col gap-1">
        <span className="text-sm text-zinc-500 dark:text-zinc-400">Source</span>

        <Select
          value={searchParams.get('source') === 'whois' ? 'whois' : 'auto'}
          onValueChange={onValueChange}
        >
          <SelectTrigger>
            <SelectValue placeholder="Source" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Auto</SelectItem>
            <SelectItem value="whois">WHOIS</SelectItem>
          </SelectContent>
        </Select>
      </Label>
    </div>
  );
};
