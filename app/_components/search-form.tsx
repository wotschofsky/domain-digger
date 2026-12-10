'use client';

import { useDebounce, useMeasure } from '@uidotdev/usehooks';
import { NetworkIcon, SearchIcon } from 'lucide-react';
import {
  useParams,
  usePathname,
  useRouter,
  useSelectedLayoutSegment,
} from 'next/navigation';
import {
  type ChangeEventHandler,
  type FC,
  type FormEvent,
  type KeyboardEventHandler,
  type MouseEventHandler,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useHotkeys } from 'react-hotkeys-hook';

import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

import { ClientOnly } from '@/components/client-only';
import { useAnalytics } from '@/lib/analytics';
import { EXAMPLE_DOMAINS } from '@/lib/data';
import { anonymizeIp } from '@/lib/ip-display';
import { withResolverParams } from '@/lib/lookup-features';
import { normalizeDomain, parseSearchInput } from '@/lib/search-parser';
import { useUserIp } from '@/lib/user-ip';
import { cn, isAppleDevice } from '@/lib/utils';

import { useSearchSuggestions } from '../api/search-suggestions/hook';
import { IpDetailsModal } from './ip-details-modal';
import { MyIpModal } from './my-ip-modal';

const SUGGESTION_OWN_IP = Symbol('suggestion-own-ip');
const SEARCH_SUGGESTIONS_DEBOUNCE_MS = 500;

const useSuggestions = (domain: string, enabled: boolean) => {
  const normalizedDomain = normalizeDomain(domain);

  const debouncedDomain = useDebounce(
    normalizedDomain,
    SEARCH_SUGGESTIONS_DEBOUNCE_MS,
  );

  const suggestions = useSearchSuggestions(
    enabled && normalizedDomain === debouncedDomain ? debouncedDomain : '',
  );

  if (normalizedDomain) return suggestions;

  return [SUGGESTION_OWN_IP, ...EXAMPLE_DOMAINS] as const;
};

const useFirstRender = () => {
  const isFirstRender = useRef(true);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
    }
  }, []);

  return isFirstRender;
};

enum FormStates {
  Initial,
  Submitting,
  Invalid,
}

type SearchFormProps = {
  autofocus?: boolean;
  subpage?: string;
};

export const SearchForm: FC<SearchFormProps> = (props) => {
  const isFirstRender = useFirstRender();

  const { reportEvent } = useAnalytics();

  const router = useRouter();
  const pathname = usePathname();
  const selectedSegment = useSelectedLayoutSegment();

  const { domain: initialValue } = useParams<{ domain?: string }>();
  const [domain, setDomain] = useState(initialValue ?? '');
  const [previousRouteDomain, setPreviousRouteDomain] = useState(initialValue);

  if (initialValue !== previousRouteDomain) {
    setPreviousRouteDomain(initialValue);

    if (initialValue) {
      setDomain(initialValue);
    }
  }

  const [state, setState] = useState<FormStates>(FormStates.Initial);
  const [suggestionsVisible, setSuggestionsVisible] = useState(false);

  const [ipDialog, setIpDialog] = useState<
    { type: 'own' } | { type: 'lookup'; ip: string } | null
  >(null);

  const detectPreview =
    suggestionsVisible && !domain.trim() && state !== FormStates.Submitting;

  const ipv4 = useUserIp(4, detectPreview);
  const ipv6 = useUserIp(6, detectPreview);

  const preview = [ipv4.data, ipv6.data]
    .filter((ip): ip is string => Boolean(ip))
    .map(anonymizeIp)
    .join(', ');

  const [measureRef, { width: inputWidth }] = useMeasure<HTMLFormElement>();
  const inputRef = useRef<HTMLInputElement>(null);

  useHotkeys(
    isAppleDevice() ? 'meta+k' : 'ctrl+k',
    () => {
      setDomain('');
      inputRef.current?.focus();
    },
    { preventDefault: true },
    [inputRef],
  );

  const redirectUser = (domain: string) => {
    setState(FormStates.Submitting);

    // Keep the current tab when searching from a results page. Route groups
    // (e.g. the DNS tab's "(dns)") map to no path segment.
    const subpage =
      props.subpage ??
      (selectedSegment && !selectedSegment.startsWith('(')
        ? selectedSegment
        : undefined);

    let target = `/lookup/${domain}`;

    if (subpage) {
      target += `/${subpage}`;
    }

    if (pathname === target) {
      router.refresh();

      setTimeout(() => {
        setState(FormStates.Initial);
      }, 150);

      return;
    }

    // Read at submit time so landing pages stay prerendered
    router.push(withResolverParams(target, window.location.search));
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();

    const domain =
      new FormData(event.currentTarget as HTMLFormElement)
        .get('domain')
        ?.toString() || '';

    const parsed = parseSearchInput(domain);

    switch (parsed.type) {
      case 'ip':
        setState(FormStates.Initial);
        setIpDialog({ type: 'lookup', ip: parsed.value });
        return;
      case 'domain':
        setState(FormStates.Initial);
        redirectUser(parsed.value);

        reportEvent('Search Form: Submit', {
          domain: parsed.value,
        });

        return;
      case 'invalid':
        setState(FormStates.Invalid);
        return;
    }
  };

  const suggestions = useSuggestions(
    domain,
    suggestionsVisible && state !== FormStates.Submitting,
  );

  const [selectedSuggestion, setSelectedSuggestion] = useState<number | null>(
    null,
  );

  const suggestionsId = useId();
  const suggestionsOpen = suggestionsVisible && Boolean(suggestions?.length);

  const activeSuggestion =
    suggestionsOpen && selectedSuggestion !== null
      ? suggestions?.[selectedSuggestion]
      : undefined;

  // Navigating away hides the page instead of unmounting it, so reset the
  // submit state here or the form is still disabled when the user goes back
  useLayoutEffect(
    () => () => {
      setState(FormStates.Initial);
      setSuggestionsVisible(false);
      setSelectedSuggestion(null);
      setIpDialog(null);
    },
    [],
  );

  const handleSelectSuggestion = (value: typeof SUGGESTION_OWN_IP | string) => {
    setState(FormStates.Initial);
    setSuggestionsVisible(false);

    if (value === SUGGESTION_OWN_IP) {
      setIpDialog({ type: 'own' });
      reportEvent('My IP: Open', {});
      return;
    }

    setDomain(value);
    redirectUser(value);

    reportEvent('Search Form: Click Suggestion', {
      domain: value,
      isExample: !domain,
    });
  };

  const handleInput: ChangeEventHandler<HTMLInputElement> = (event) => {
    setDomain(event.currentTarget.value);
    setSelectedSuggestion(null);
  };

  const handleSuggestionMouseDown: MouseEventHandler<HTMLDivElement> = (
    event,
  ) => {
    // Keep the input focused: blur can remove the option before click fires.
    event.preventDefault();
  };

  const handleKeyDown: KeyboardEventHandler<HTMLInputElement> = (event) => {
    if (!(suggestionsVisible && suggestions && suggestions.length > 0)) {
      if (event.currentTarget.value !== '') {
        setSuggestionsVisible(true);
      }

      return;
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();

        setSelectedSuggestion((prev) => {
          if (prev === null) return 0;
          if (prev >= suggestions.length - 1) return null;

          return prev + 1;
        });

        break;
      case 'ArrowUp':
        event.preventDefault();

        setSelectedSuggestion((prev) => {
          if (prev === null || prev >= suggestions.length) {
            return suggestions.length - 1;
          }

          if (prev === 0) return null;

          return prev - 1;
        });

        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (selectedSuggestion !== null) {
          event.preventDefault();
          setSelectedSuggestion(null);
        }

        break;
      case 'Enter':
        if (activeSuggestion !== undefined) {
          event.preventDefault();
          handleSelectSuggestion(activeSuggestion);
        }

        break;
      case 'Escape':
        setSuggestionsVisible(false);

        if (selectedSuggestion !== null) {
          setSelectedSuggestion(null);
        }

        break;
    }
  };

  const handleFocus = () => {
    // Suggestions must not show on initial load without user interaction.
    if (isFirstRender.current) return;

    setSuggestionsVisible(true);
  };

  const handleIpDialogOpenChange = (open: boolean) => {
    if (!open) {
      setIpDialog(null);
      inputRef.current?.focus();
    }
  };

  return (
    <>
      <form ref={measureRef} className="relative" onSubmit={handleSubmit}>
        {initialValue && domain === initialValue ? (
          /* oxlint-disable-next-line nextjs/no-img-element --
             Google serves a 64px favicon. */
          <img
            className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2"
            src={`https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(initialValue)}`}
            alt=""
          />
        ) : (
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-zinc-500 dark:text-zinc-400" />
        )}

        <Input
          ref={inputRef}
          name="domain"
          className="w-full pl-9!"
          data-invalid={state === FormStates.Invalid ? '' : undefined}
          type="text"
          required
          autoComplete="off"
          placeholder={
            (inputWidth || Infinity) >= 300
              ? 'Search any domain, URL, email or IP'
              : 'Search'
          }
          aria-label="Domain"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={suggestionsOpen}
          aria-controls={suggestionsOpen ? suggestionsId : undefined}
          aria-activedescendant={
            activeSuggestion === undefined
              ? undefined
              : `${suggestionsId}-${selectedSuggestion}`
          }
          enterKeyHint="go"
          value={
            typeof activeSuggestion === 'string' ? activeSuggestion : domain
          }
          onChange={handleInput}
          onKeyDown={handleKeyDown}
          onFocus={handleFocus}
          onClick={handleFocus}
          onBlur={() => {
            setTimeout(() => {
              setSuggestionsVisible(false);
            }, 100);
          }}
          disabled={state === FormStates.Submitting}
          /* oxlint-disable-next-line jsx-a11y/no-autofocus -- Enabled only on
             pages where search is the primary action. */
          autoFocus={props.autofocus}
        />

        {state === FormStates.Submitting ? (
          <div className="absolute top-1/2 right-3 flex -translate-y-1/2 flex-col justify-center">
            <Spinner className="size-4" />
          </div>
        ) : (
          <ClientOnly>
            <kbd className="pointer-events-none absolute top-1/2 right-3 hidden h-5 -translate-y-1/2 items-center gap-1 rounded border border-zinc-200 bg-zinc-100 px-1.5 font-mono text-[10px] font-medium opacity-100 select-none sm:flex dark:border-zinc-700 dark:bg-zinc-800">
              {isAppleDevice() ? (
                <>
                  <span className="text-xs">⌘</span>K
                </>
              ) : (
                'ctrl+k'
              )}
            </kbd>
          </ClientOnly>
        )}

        {suggestionsOpen && (
          <Card className="absolute top-full left-0 z-10 h-min max-w-full p-1">
            <div
              id={suggestionsId}
              /* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role --
                 Native suggestions cannot render the icons and IP preview. */
              role="listbox"
              aria-label="Search suggestions"
            >
              {suggestions?.map((value, index) => (
                /* oxlint-disable-next-line
                   jsx-a11y/click-events-have-key-events -- Arrow keys and
                   Enter are handled by the focused combobox. */
                <div
                  key={value.toString()}
                  id={`${suggestionsId}-${index}`}
                  /* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role --
                     A native option cannot render this rich suggestion. */
                  role="option"
                  tabIndex={-1}
                  aria-selected={selectedSuggestion === index}
                  className={cn(
                    'flex cursor-pointer items-center rounded-lg px-2 py-1 text-sm hover:bg-black/5 dark:hover:bg-white/10',
                    {
                      'bg-black/5 dark:bg-white/10':
                        selectedSuggestion === index,
                    },
                  )}
                  onMouseDown={handleSuggestionMouseDown}
                  onClick={() => handleSelectSuggestion(value)}
                >
                  {value === SUGGESTION_OWN_IP ? (
                    <>
                      <NetworkIcon className="mr-2 inline-block size-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
                      <span className="min-w-0 truncate" title={preview}>
                        Your IP addresses
                        {preview && ` (${preview})`}
                      </span>
                    </>
                  ) : (
                    <>
                      {/* oxlint-disable-next-line nextjs/no-img-element --
                          Google serves a 64px favicon. */}
                      <img
                        className="mr-2 inline-block size-4"
                        src={`https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(value)}`}
                        alt=""
                      />
                      {value}
                    </>
                  )}
                </div>
              ))}
            </div>
          </Card>
        )}
      </form>

      {ipDialog?.type === 'own' && (
        <MyIpModal open onOpenChange={handleIpDialogOpenChange} />
      )}
      {ipDialog?.type === 'lookup' && (
        <IpDetailsModal
          ip={ipDialog.ip}
          open
          onOpenChange={handleIpDialogOpenChange}
        />
      )}
    </>
  );
};
