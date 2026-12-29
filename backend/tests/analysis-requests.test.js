import { jest } from '@jest/globals';
import {
  AnalysisTimeout,
  ProviderUnavailable,
  createAnalysisRequests
} from '../services/analysisRequests.js';

afterEach(() => jest.useRealTimers());

test('aborts a stalled provider and clears the per-call timer', async () => {
  jest.useFakeTimers();
  const model = { generateContent: jest.fn(() => new Promise(() => {})) };
  const requests = createAnalysisRequests(model);
  const result = expect(requests.generate('section')).rejects.toThrow(AnalysisTimeout);
  await jest.advanceTimersByTimeAsync(30000);
  await result;
  expect(model.generateContent.mock.calls[0][1].signal.aborted).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

test('caps a late request at the shared deadline and stops scheduling', async () => {
  jest.useFakeTimers();
  const model = { generateContent: jest.fn(() => new Promise(() => {})) };
  const requests = createAnalysisRequests(model);
  jest.advanceTimersByTime(119000);
  const result = expect(requests.generate('late')).rejects.toThrow(AnalysisTimeout);
  await jest.advanceTimersByTimeAsync(1000);
  await result;
  await expect(requests.generate('next')).rejects.toThrow(AnalysisTimeout);
  expect(model.generateContent).toHaveBeenCalledTimes(1);
});

test('corrections and temporary failures share one retry budget', async () => {
  const model = { generateContent: jest.fn()
    .mockResolvedValueOnce('ok')
    .mockRejectedValueOnce({ status: 503 }) };
  const requests = createAnalysisRequests(model, { extraAttempts: 1 });
  await requests.generate('correction', true);
  await expect(requests.generate('later')).rejects.toThrow(ProviderUnavailable);
  expect(model.generateContent).toHaveBeenCalledTimes(2);
});
