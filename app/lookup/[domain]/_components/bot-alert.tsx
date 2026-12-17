import { log } from 'evlog';
import { ShieldAlertIcon } from 'lucide-react';
import { headers } from 'next/headers';

import { isUserBot } from '@/lib/api';

import { IconAlert } from './icon-alert';

export const getBotAlert = async (domain: string) => {
  const headersList = await headers();
  const { isBot, userAgent } = isUserBot(headersList);

  if (isBot) {
    log.info({ message: 'bot_blocked', userAgent, domain });

    return (
      <IconAlert
        className="mx-auto mt-24"
        icon={ShieldAlertIcon}
        title="Bot or crawler detected!"
      >
        To protect our infrastructure, this page is not available for bots or
        crawlers.
        <br />
        But don&apos;t be sad, there&apos;s nothing to crawl here anyway.
      </IconAlert>
    );
  }
};
