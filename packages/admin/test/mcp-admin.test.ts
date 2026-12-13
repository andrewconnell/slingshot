import { describe, expect, it } from 'vitest';
import { callApi, createDomainViaApi, newAccount } from './helpers/api';
import { captureLogs } from './helpers/fetch-mock';
import { callTool, mcpPost } from './helpers/mcp';

describe('domain tools', () => {
  it('runs the domain lifecycle', async () => {
    const { token } = await newAccount();
    const hostname = `Bücher-${crypto.randomUUID().slice(0, 8)}.example.net`;
    const created = await callTool(token, 'create_domain', { hostname });
    expect(created.isError, created.text[0]).toBe(false);
    const host: string = created.structured.domain.hostname;
    expect(host).toMatch(/^xn--bcher-/);
    expect(created.text[0]).toMatch(/^Added domain /);
    expect(created.text[0].endsWith(`slingshot domain attach ${host}`)).toBe(true);

    const list = await callTool(token, 'list_domains');
    expect(list.text[0]).toBe('1 domain.');
    expect(list.structured.domains.map((d: { hostname: string }) => d.hostname)).toContain(host);

    const got = await callTool(token, 'get_domain', { hostname: host });
    expect(got.structured.domain.hostname).toBe(host);

    const updated = await callTool(token, 'update_domain', {
      hostname: host,
      rootDestination: 'https://example.com/',
    });
    expect(updated.structured.domain.rootDestination).toBe('https://example.com/');

    const empty = await callTool(token, 'update_domain', { hostname: host });
    expect(empty.isError).toBe(true);
    expect(empty.text[0]).toMatch(/^invalid_request:/);
  });

  it('refuses to delete a domain with links, then deletes it', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const link = await callApi(token, 'POST', '/links', {
      domain: host,
      slug: 'a',
      destination: 'https://example.com/a',
      openGraph: 'skip',
    });
    expect(link.status).toBe(201);
    const refused = await callTool(token, 'delete_domain', { hostname: host });
    expect(refused.isError).toBe(true);
    expect(refused.text[0]).toMatch(/^domain_in_use:/);
    await callApi(token, 'DELETE', `/links/${link.body.id}`);
    const deleted = await callTool(token, 'delete_domain', { hostname: host });
    expect(deleted.isError, deleted.text[0]).toBe(false);
    expect(deleted.structured).toEqual({ deleted: host });
  });

  it("does not show another account's domain", async () => {
    const mine = await newAccount();
    const other = await newAccount();
    const host = await createDomainViaApi(other.token);
    const res = await callTool(mine.token, 'get_domain', { hostname: host });
    expect(res.isError).toBe(true);
    expect(res.text[0]).toMatch(/^not_found:/);
  });
});

describe('template tools', () => {
  it('runs the template lifecycle', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const created = await callTool(token, 'create_template', {
      name: 't1',
      domain: host,
      tags: ['social'],
      slugPattern: '{stem}-x',
    });
    expect(created.isError, created.text[0]).toBe(false);
    expect(created.structured.template.slugPattern).toBe('{stem}-x');
    expect(created.text[0]).toBe(`Created template t1 on ${host}.`);

    const dup = await callTool(token, 'create_template', { name: 't1', domain: host });
    expect(dup.text[0]).toMatch(/^template_exists:/);

    const list = await callTool(token, 'list_templates', { domain: host });
    expect(list.structured.templates).toHaveLength(1);
    expect(list.text[0]).toBe('1 template.');
    expect((await callTool(token, 'list_templates')).structured.templates).toHaveLength(1);

    const got = await callTool(token, 'get_template', { name: 't1' });
    expect(got.structured.template.name).toBe('t1');

    const renamed = await callTool(token, 'update_template', {
      name: 't1',
      newName: 't2',
      tags: [],
    });
    expect(renamed.isError, renamed.text[0]).toBe(false);
    expect(renamed.structured.template.name).toBe('t2');
    expect(renamed.structured.template.tags).toEqual([]);

    const kept = await callTool(token, 'update_template', { name: 't2', ogPassthrough: true });
    expect(kept.structured.template.name).toBe('t2');
    expect(kept.structured.template.ogPassthrough).toBe(true);

    const gone = await callTool(token, 'get_template', { name: 't1' });
    expect(gone.text[0]).toMatch(/^not_found:/);

    const deleted = await callTool(token, 'delete_template', { name: 't2' });
    expect(deleted.structured).toEqual({ deleted: 't2' });
  });
});

describe('template tools across accounts', () => {
  it("answers not_found for another account's template and leaves it alone", async () => {
    const mine = await newAccount();
    const other = await newAccount();
    const host = await createDomainViaApi(other.token);
    const made = await callTool(other.token, 'create_template', {
      name: 'theirs',
      domain: host,
      tags: ['keep'],
    });
    expect(made.isError, made.text[0]).toBe(false);

    for (const [tool, args] of [
      ['get_template', { name: 'theirs' }],
      ['update_template', { name: 'theirs', tags: ['hijacked'] }],
      ['delete_template', { name: 'theirs' }],
    ] as const) {
      const res = await callTool(mine.token, tool, args);
      expect(res.isError, tool).toBe(true);
      expect(res.text[0], tool).toMatch(/^not_found:/);
    }

    const after = await callTool(other.token, 'get_template', { name: 'theirs' });
    expect(after.structured.template).toEqual(made.structured.template);
  });
});

describe('token tools', () => {
  it('returns the plaintext once and logs nothing', async () => {
    const logs = captureLogs();
    const { token } = await newAccount();
    const created = await mcpPost(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'create_token', arguments: { name: 'agent' } },
    });
    expect(created.headers.get('Cache-Control')).toBe('no-store');
    const result = created.messages.find((m) => m.id === 1).result;
    const plaintext: string = result.structuredContent.token.token;
    expect(plaintext).toMatch(/^slt_[A-Za-z0-9_-]{43}$/);
    expect(result.content[0].text).toBe(
      'Created API token agent. Copy it now: it is not shown again.',
    );
    const id: string = result.structuredContent.token.id;

    const who = await callTool(plaintext, 'whoami');
    expect(who.structured.via).toBe('api_token');

    const list = await callTool(token, 'list_tokens');
    expect(list.structured.tokens).toContainEqual(expect.objectContaining({ id, name: 'agent' }));
    expect(JSON.stringify(list.structured)).not.toContain(plaintext);
    expect(list.text.join('\n')).not.toContain(plaintext);
    expect(list.text[0]).toMatch(/^\d+ API tokens?\.$/);

    const revoked = await callTool(token, 'revoke_token', { id });
    expect(revoked.structured).toEqual({ revoked: id });
    expect(revoked.text[0]).toBe(`Revoked API token ${id}.`);
    const after = await mcpPost(plaintext, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'whoami', arguments: {} },
    });
    expect(after.status).toBe(401);
    expect(after.headers.get('WWW-Authenticate')).toContain('resource_metadata=');

    const missing = await callTool(token, 'revoke_token', { id: crypto.randomUUID() });
    expect(missing.isError).toBe(true);
    expect(missing.text[0]).toBe('not_found: No such token.');

    expect(logs.text()).not.toContain(plaintext);
  });

  it('rejects an unknown key on create_token', async () => {
    const { token } = await newAccount();
    const res = await callTool(token, 'create_token', { name: 'x', extra: 1 });
    expect(res.isError).toBe(true);
  });
});

