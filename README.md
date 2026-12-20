# My Home Page

A small Vite homepage with a chat that connects to an OpenAI-compatible local AI server. The API key stays in the Node server environment and is never sent to the browser.

## Configure the local AI

Create `.env.local` from `.env.example` and set `LOCAL_AI_API_KEY` to your HomeDroid API key. The default API URL is `http://192.168.100.56:8090/v1`; change `LOCAL_AI_BASE_URL` if your server address changes.

The local service should provide `GET /models` and `POST /chat/completions`.

## Run in development

Use Node.js 20.12 or newer. In one terminal, start the API bridge:

```sh
npm run dev:api
```

In another terminal, start Vite:

```sh
npm run dev
```

Open the address printed by Vite. Its `/api` requests are forwarded to the local API bridge.

## Build and run

```sh
npm run build
npm start
```

The homepage and API bridge are served together on port `3001` by default. Set `PORT` to change the port. The server binds to all network interfaces by default so other devices on your home network can open it; use `HOST=127.0.0.1` if it should only be available on the server itself. Only expose this page on a trusted network.
