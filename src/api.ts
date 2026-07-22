// Cliente genérico da API do desafio. Trata o rate limit (429) sozinho,
// com backoff exponencial, e lança erro pros outros status não-OK.

function esperar(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function apiFetch<T>(
  baseUrl: string,
  token: string,
  path: string,
  options: RequestInit = {},
  onRetry?: (tentativa: number, esperaMs: number) => void
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };

  const maxTentativas = 5;
  let tentativa = 0;

  while (true) {
    const resp = await fetch(`${baseUrl}${path}`, { ...options, headers });

    if (resp.status === 429) {
      tentativa += 1;
      if (tentativa > maxTentativas) {
        throw new Error(`429 persistente em ${path} após ${maxTentativas} tentativas`);
      }
      const esperaMs = 500 * 2 ** tentativa;
      onRetry?.(tentativa, esperaMs);
      await esperar(esperaMs);
      continue;
    }

    if (!resp.ok) {
      const texto = await resp.text().catch(() => '');
      throw new Error(`${resp.status} em ${path}: ${texto}`);
    }

    return resp.json() as Promise<T>;
  }
}
