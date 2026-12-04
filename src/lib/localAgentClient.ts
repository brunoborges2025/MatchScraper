export const LOCAL_AGENT_ORIGINS = [
  'http://127.0.0.1:17420',
  'http://localhost:17420',
] as const;

export interface LocalAgentPingInfo {
  origin: string;
  version: string;
  agent_host: string;
  running: boolean;
  progress_text: string;
  total_posts: number;
}

export function isRunningInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export async function pingLocalAgent(timeoutMs = 1500): Promise<LocalAgentPingInfo | null> {
  for (const origin of LOCAL_AGENT_ORIGINS) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(`${origin}/ping`, {
        cache: 'no-store',
        signal: ctrl.signal,
      });
      window.clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (data?.ok) {
          return {
            origin,
            version: typeof data.version === 'string' ? data.version : '2.1.0',
            agent_host: typeof data.agent_host === 'string' ? data.agent_host : 'Seu computador',
            running: Boolean(data.running),
            progress_text: typeof data.progress_text === 'string' ? data.progress_text : '',
            total_posts: Number(data.total_posts) || 0,
          };
        }
      }
    } catch {
      // Try next loopback alias
    }
  }
  return null;
}
