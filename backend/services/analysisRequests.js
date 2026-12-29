import { setTimeout as sleep } from 'node:timers/promises';

export class AnalysisTimeout extends Error {}
export class ProviderUnavailable extends Error {}

const retryable = new Set([429, 500, 502, 503, 504]);
const delays = [1000, 2500];

// One budget per scan. Reserve a first attempt for each section and synthesis.
// Both transport retries and model corrections consume the shared allowance.
export function createAnalysisRequests(model, {
  deadlineMs = 120000,
  callMs = 30000,
  extraAttempts = 4
} = {}) {
  const deadline = Date.now() + deadlineMs;
  let remainingRetries = extraAttempts;

  function remainingTime() {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new AnalysisTimeout();
    return remaining;
  }

  async function call(prompt) {
    const duration = Math.min(callMs, remainingTime());
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new AnalysisTimeout());
          controller.abort();
        }, duration);
      });
      return await Promise.race([
        timeout,
        model.generateContent(prompt, { signal: controller.signal })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function generate(prompt, correction = false) {
    for (let attempt = 0; ; attempt++) {
      remainingTime();
      if (correction || attempt > 0) {
        if (remainingRetries <= 0) throw new ProviderUnavailable();
        remainingRetries--;
      }
      try {
        return await call(prompt);
      } catch (error) {
        if (!retryable.has(error?.status)) throw error;
        if (attempt >= delays.length || !remainingRetries) throw new ProviderUnavailable();
        if (delays[attempt] >= remainingTime()) throw new AnalysisTimeout();
        await sleep(delays[attempt]);
      }
    }
  }

  return { generate, remainingTime };
}
