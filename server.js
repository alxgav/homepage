import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultBaseUrl = 'http://192.168.100.56:8090/v1';
const projectRoot = fileURLToPath(new URL('.', import.meta.url));
try {
  process.loadEnvFile(resolve(projectRoot, '.env.local'));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(payload));
}

function sendError(response, status, message) {
  sendJson(response, status, { error: { message } });
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 128_000) {
      return { error: 'Request is too large.' };
    }
    chunks.push(chunk);
  }
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch (error) {
    if (error instanceof SyntaxError) return { error: 'Request body must be valid JSON.' };
    throw error;
  }
}

function buildUpstreamUrl(baseUrl, resource) {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const url = new URL(resource, normalizedBase);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('LOCAL_AI_BASE_URL must use HTTP or HTTPS.');
  }
  return url;
}

export function createAppServer({
  baseUrl = process.env.LOCAL_AI_BASE_URL || defaultBaseUrl,
  apiKey = process.env.LOCAL_AI_API_KEY || '',
  staticDir = resolve(projectRoot, 'dist'),
  fetchImpl = fetch,
} = {}) {
  const modelsUrl = buildUpstreamUrl(baseUrl, 'models');
  const chatUrl = buildUpstreamUrl(baseUrl, 'chat/completions');

  async function proxyToLocalAi(url, payload) {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    try {
      const upstream = await fetchImpl(url, {
        method: payload ? 'POST' : 'GET',
        headers,
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        signal: AbortSignal.timeout(120_000),
      });
      const text = await upstream.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return {
          status: upstream.ok ? 502 : upstream.status,
          data: { error: { message: `Local AI returned an unreadable response (${upstream.status}).` } },
        };
      }
      return { status: upstream.status, data };
    } catch (error) {
      if (error instanceof TypeError || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        return {
          status: error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 504 : 502,
          data: { error: { message: 'Could not reach the local AI server. Check that it is running and reachable.' } },
        };
      }
      throw error;
    }
  }

  async function handleApi(request, response, pathname) {
    if (pathname === '/api/health' && request.method === 'GET') {
      sendJson(response, 200, { configured: Boolean(apiKey) });
      return;
    }
    if (pathname === '/api/models' && request.method === 'GET') {
      if (!apiKey) {
        sendError(response, 503, 'Set LOCAL_AI_API_KEY in .env.local, then restart the server.');
        return;
      }
      const result = await proxyToLocalAi(modelsUrl);
      sendJson(response, result.status, result.data);
      return;
    }
    if (pathname === '/api/chat' && request.method === 'POST') {
      if (!apiKey) {
        sendError(response, 503, 'Set LOCAL_AI_API_KEY in .env.local, then restart the server.');
        return;
      }
      if (!request.headers['content-type']?.includes('application/json')) {
        sendError(response, 415, 'Content-Type must be application/json.');
        return;
      }
      const body = await readJsonBody(request);
      if (body.error) {
        sendError(response, body.error === 'Request is too large.' ? 413 : 400, body.error);
        return;
      }
      const { model, messages } = body.value ?? {};
      if (typeof model !== 'string' || !model.trim() || model.length > 200) {
        sendError(response, 400, 'A valid model ID is required.');
        return;
      }
      if (!Array.isArray(messages) || messages.length === 0 || messages.length > 80) {
        sendError(response, 400, 'Messages must be a non-empty array with at most 80 entries.');
        return;
      }
      let totalContentLength = 0;
      const validMessages = [];
      for (const message of messages) {
        if (
          !message ||
          !['user', 'assistant'].includes(message.role) ||
          typeof message.content !== 'string' ||
          message.content.length > 8_000
        ) {
          sendError(response, 400, 'Each message must have a user or assistant role and text under 8,000 characters.');
          return;
        }
        totalContentLength += message.content.length;
        validMessages.push({ role: message.role, content: message.content });
      }
      if (totalContentLength > 40_000) {
        sendError(response, 413, 'Conversation is too long. Clear it and try again.');
        return;
      }

      const result = await proxyToLocalAi(chatUrl, {
        model: model.trim(),
        messages: [
          { role: 'system', content: "You are a helpful personal assistant. Reply in the user's language." },
          ...validMessages,
        ],
        stream: false,
      });
      sendJson(response, result.status, result.data);
      return;
    }
    sendError(response, 404, 'API endpoint not found.');
  }

  async function servePage(request, response, pathname) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendError(response, 405, 'Method not allowed.');
      return;
    }

    const decodedPath = decodeURIComponent(pathname);
    const root = resolve(staticDir);
    const file = resolve(root, `.${decodedPath === '/' ? '/index.html' : decodedPath}`);
    if (!file.startsWith(`${root}${sep}`)) {
      sendError(response, 404, 'Page not found.');
      return;
    }

    try {
      const contents = await readFile(file);
      response.writeHead(200, {
        'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600',
        'Content-Type': mimeTypes[extname(file)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : contents);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        sendError(response, 404, file === resolve(root, 'index.html') ? 'Build the site first with npm run build.' : 'Page not found.');
        return;
      }
      throw error;
    }
  }

  return createServer((request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://localhost');
    const operation = requestUrl.pathname.startsWith('/api/')
      ? handleApi(request, response, requestUrl.pathname)
      : servePage(request, response, requestUrl.pathname);
    operation.catch((error) => {
      console.error('Request failed:', error);
      if (!response.headersSent) sendError(response, 500, 'The homepage server encountered an unexpected error.');
      else response.destroy(error);
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 3001);
  server.listen(port, host, () => {
    console.log(`My Home Page server listening on http://${host}:${port}`);
  });
}
