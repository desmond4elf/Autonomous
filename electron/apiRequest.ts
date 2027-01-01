import { authorizationHeader, effectiveApiKey } from './shared';

/** Shared URL building for chat completions and model listing. */
export function apiEndpoint(baseUrl: string, resource: 'chat/completions' | 'models'): string | null {
  const base = baseUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (base.endsWith('/' + resource)) return base;
  // Gemini's OpenAI-compatible base is /v1beta/openai/.
  if (base.endsWith('/openai') || base.endsWith('/v1')) return base + '/' + resource;
  return base + '/v1/' + resource;
}

export function chatEndpoint(baseUrl: string): string | null {
  return apiEndpoint(baseUrl, 'chat/completions');
}

export function modelsEndpoint(baseUrl: string): string | null {
  return apiEndpoint(baseUrl, 'models');
}

/** Shared authentication for chat completions and model listing. */
export function apiAuthHeaders(apiKey: string, useApiKey = true): Record<string, string> {
  return authorizationHeader(effectiveApiKey(apiKey, useApiKey));
}

export function redactApiKey(message: string, apiKey: string): string {
  const secret = apiKey.trim();
  return secret ? message.split(secret).join('') : message;
}

/** Path only: never expose credentials, query parameters or fragments in an error. */
export function apiErrorPath(endpoint: string, apiKey: string): string {
  try {
    let result = new URL(endpoint).pathname;
    const secret = apiKey.trim();
    if (secret) result = result.split(secret).join('').split(encodeURIComponent(secret)).join('');
    return result;
  } catch {
    return '';
  }
}
