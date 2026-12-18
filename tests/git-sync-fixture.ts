import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export async function testForge(beforeReply?: (method: string, url: URL) => Promise<void>) {
  const labels = [
    { id: 1, name: 'launch' },
    { id: 2, name: 'other' },
  ];
  const issues: {
    id: number;
    number: number;
    title: string;
    body: string;
    state: string;
    labels: { name: string }[];
    assignees?: { login: string }[];
  }[] = [
    {
      id: 100,
      number: 1,
      title: 'Update the checkout flow',
      body: 'Check card validation.',
      state: 'open',
      labels: [{ name: 'launch' }],
    },
    { id: 101, number: 2, title: 'Archived', body: '', state: 'closed', labels: [] },
    {
      id: 102,
      number: 3,
      title: 'Refactor exports',
      body: '',
      state: 'open',
      labels: [{ name: 'other' }],
    },
  ];
  const comments: {
    id: number;
    body: string;
    user: { login: string };
    created_at: string;
    number: number;
  }[] = [];
  const writes: string[] = [];
  const flags = { lostResponse: false, forbidden: false, unavailable: false };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const send = async (data: unknown, status = 200) => {
      const payload = JSON.stringify(data);
      await beforeReply?.(req.method!, url);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(payload);
    };
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw.startsWith('{') ? JSON.parse(raw) : {};
    const path = url.pathname.replace('/api/v1', '');
    if (req.method !== 'GET') {
      writes.push(req.method + ' ' + path);
      if (flags.forbidden) return send({ error: 'provider secret' }, 403);
    }
    if (Number(url.searchParams.get('page')) > 1) return send([]);
    if (path === '/user/repos')
      return send([
        { full_name: 'acme/payments', private: true },
        { full_name: 'acme/mobile', private: false },
      ]);
    if (path === '/user') return send({ id: 15, login: 'developer' });
    if (path === '/login/oauth/access_token')
      return send({
        access_token: 'oauth-access',
        refresh_token: 'oauth-refresh',
        expires_in: 3600,
      });
    if (path === '/repos/acme/payments/labels') return send(labels);
    if (path === '/repos/acme/payments/issues/1/labels' && req.method === 'PUT') {
      issues[0].labels = labels.filter((label) => body.labels.includes(label.id));
      return send(issues[0].labels);
    }
    const match = path.match(/^\/repos\/acme\/(payments|mobile)\/issues(?:\/(\d+))?(\/comments)?$/);
    if (!match) return send({}, 404);
    const number = Number(match[2]);
    if (match[3]) {
      if (req.method === 'POST') {
        const comment = {
          id: comments.length + 50,
          body: body.body,
          user: { login: 'developer' },
          created_at: new Date().toISOString(),
          number,
        };
        comments.push(comment);
        return send(comment, 201);
      }
      return send(comments.filter((c) => c.number === number));
    }
    if (!number) {
      if (req.method === 'POST') {
        const issue = {
          id: 100 + issues.length,
          number: issues.length + 1,
          title: body.title,
          body: body.body,
          state: 'open',
          labels: [],
        };
        issues.push(issue);
        if (flags.lostResponse) {
          flags.lostResponse = false;
          res.destroy();
          return;
        }
        return send(issue, 201);
      }
      if (flags.unavailable) return send({}, 503);
      return send(
        match[1] === 'mobile'
          ? []
          : issues.filter(
              (issue) => url.searchParams.get('state') !== 'open' || issue.state === 'open',
            ),
      );
    }
    const issue = issues.find((row) => row.number === number);
    if (!issue) return send({}, 404);
    if (req.method === 'PATCH') {
      if (body.assignees) body.assignees = body.assignees.map((login: string) => ({ login }));
      Object.assign(issue, body);
    }
    return send(issue);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    issues,
    comments,
    flags,
    writes,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
