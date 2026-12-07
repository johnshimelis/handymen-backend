import { getConfig } from '../config/env.js';

/**
 * SMS delivery abstraction.
 *
 * Providers:
 *  - console: development only. Writes the message to the server log. This is
 *    NOT delivery; the API reports `delivered: false` so nothing pretends otherwise.
 *  - none:    no provider configured. sendSms throws SmsNotConfiguredError.
 *
 * A real provider (e.g. an Ethiopian SMS gateway or Ethio Telecom bulk SMS)
 * must be added as a new adapter here once a merchant account, documented API
 * and credentials exist. No provider endpoints are invented in this codebase.
 */

export class SmsNotConfiguredError extends Error {
  constructor() {
    super('SMS delivery is not configured on this server');
    this.name = 'SmsNotConfiguredError';
    this.status = 503;
  }
}

const adapters = {
  console: async ({ to, body }) => {
    const { isProduction } = getConfig();
    if (isProduction) throw new SmsNotConfiguredError();
    console.log(`[sms:console] to=${to} body=${JSON.stringify(body)}`);
    return { delivered: false, provider: 'console' };
  },
  none: async () => {
    throw new SmsNotConfiguredError();
  },
};

export const sendSms = async ({ to, body }) => {
  const { sms } = getConfig();
  const adapter = adapters[sms.provider];
  if (!adapter) throw new SmsNotConfiguredError();
  return adapter({ to, body });
};
