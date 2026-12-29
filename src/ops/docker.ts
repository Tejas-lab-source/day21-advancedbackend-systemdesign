import http from 'node:http';
import { config } from '../shared/config.ts';

// Talks to Docker on this laptop, so the chaos buttons stop REAL containers.
// The Docker socket gives full control of the machine. Never do this on a public server.

function docker<T>(method: string, path: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath: '/var/run/docker.sock', method, path }, async (response) => {
      let body = '';
      for await (const chunk of response) body += chunk;
      // 304 means "already in that state", 409 means "is not running". Both are fine for our buttons.
      if (response.statusCode! < 400 || response.statusCode === 409) resolve(body ? JSON.parse(body) : undefined);
      else reject(new Error(`Docker answered ${response.statusCode}: ${body}`));
    });
    request.on('error', reject);
    request.end();
  });
}

export type Container = { id: string; service: string; running: boolean };

/** Only the containers of this project, found by the labels that Docker Compose adds. */
export async function listContainers(): Promise<Container[]> {
  const filters = JSON.stringify({ label: [`com.docker.compose.project=${config.composeProject}`] });
  const all = await docker<{ Id: string; State: string; Labels: Record<string, string> }[]>(
    'GET', `/containers/json?all=1&filters=${encodeURIComponent(filters)}`);
  return all.map((one) => ({
    id: one.Id,
    service: one.Labels['com.docker.compose.service'],
    running: one.State === 'running',
  }));
}

type Action = 'kill' | 'stop' | 'start' | 'restart';

/** "kill" is SIGKILL: the process gets no chance to clean up. "stop" asks nicely first. */
export async function control(service: string, action: Action) {
  const container = (await listContainers()).find((one) => one.service === service);
  if (!container) throw new Error(`No container for ${service}`);
  await docker('POST', `/containers/${container.id}/${action}`);
}
