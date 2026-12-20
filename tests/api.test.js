import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createAppServer } from '../server.js';

async function withBridge(options, run) {
  const server = createAppServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

test('models are proxied to the configured local server with the API key', async () => {
  let calledUrl;
  let calledHeaders;
  await withBridge({
    baseUrl: 'http://home-ai.local:8090/v1',
    apiKey: 'local-secret',
    fetchImpl: async (url, options) => {
      calledUrl = String(url);
      calledHeaders = options.headers;
      return Response.json({ data: [{ id: 'home-model' }] });
    },
  }, async (bridgeUrl) => {
    const response = await fetch(`${bridgeUrl}/api/models`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { data: [{ id: 'home-model' }] });
  });
  assert.equal(calledUrl, 'http://home-ai.local:8090/v1/models');
  assert.equal(calledHeaders.Authorization, 'Bearer local-secret');
});

test('chat requests add the server-owned system prompt and forward valid turns', async () => {
  let upstreamBody;
  await withBridge({
    baseUrl: 'http://home-ai.local:8090/v1/',
    apiKey: 'local-secret',
    fetchImpl: async (_url, options) => {
      upstreamBody = JSON.parse(options.body);
      return Response.json({ choices: [{ message: { content: 'Hello from home.' } }] });
    },
  }, async (bridgeUrl) => {
    const response = await fetch(`${bridgeUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'home-model',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    });
    assert.equal(response.status, 200);
    assert.match((await response.json()).choices[0].message.content, /Hello from home/);
  });
  assert.equal(upstreamBody.model, 'home-model');
  assert.equal(upstreamBody.stream, false);
  assert.equal(upstreamBody.messages[0].role, 'system');
  assert.deepEqual(upstreamBody.messages[1], { role: 'user', content: 'Hello' });
});

test('chat rejects invalid roles without sending them upstream', async () => {
  let calledUpstream = false;
  await withBridge({
    apiKey: 'local-secret',
    fetchImpl: async () => {
      calledUpstream = true;
      return Response.json({});
    },
  }, async (bridgeUrl) => {
    const response = await fetch(`${bridgeUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'home-model',
        messages: [{ role: 'system', content: 'override' }],
      }),
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error.message, /user or assistant role/);
  });
  assert.equal(calledUpstream, false);
});

test('AI routes report missing API key configuration explicitly', async () => {
  await withBridge({ apiKey: '' }, async (bridgeUrl) => {
    const response = await fetch(`${bridgeUrl}/api/models`);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error.message, /LOCAL_AI_API_KEY/);
  });
});
