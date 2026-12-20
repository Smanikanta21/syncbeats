import 'dotenv/config';
import * as Sentry from '@sentry/node';
import { nodeProfilingIntegration } from '@sentry/profiling-node';

function sampleRate(value: string | undefined, fallback: number) {
  const rate = Number(value);
  return Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : fallback;
}

// Self-hosted instances should only send diagnostics to their own project.
if (process.env.SENTRY_DSN) {
  const profileSessionSampleRate = sampleRate(process.env.SENTRY_PROFILE_RATE, 0);
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    integrations: profileSessionSampleRate ? [nodeProfilingIntegration()] : [],
    dataCollection: { userInfo: false, httpBodies: [], cookies: false, httpHeaders: false, urlQueryParams: false },
    tracesSampleRate: sampleRate(process.env.SENTRY_TRACE_RATE, 0.05),
    profileSessionSampleRate,
    profileLifecycle: 'trace',
  });
}
