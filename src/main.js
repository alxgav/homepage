const chatForm = document.querySelector('#chat-form');
const chatInput = document.querySelector('#chat-input');
const sendButton = document.querySelector('#send-button');
const clearButton = document.querySelector('#clear-chat');
const messagesElement = document.querySelector('#chat-messages');
const errorElement = document.querySelector('#chat-error');
const connectionCard = document.querySelector('.connection-card');
const connectionTitle = document.querySelector('#connection-title');
const connectionDetail = document.querySelector('#connection-detail');
const modelLabel = document.querySelector('#chat-model-label');
const suggestions = [...document.querySelectorAll('.suggestion-chip')];

let selectedModel = '';
let conversation = [];
let isSending = false;

function updateClock() {
  const now = new Date();
  document.querySelector('#local-date').textContent = new Intl.DateTimeFormat('en', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(now).toUpperCase();
  document.querySelector('#local-time').textContent = new Intl.DateTimeFormat('en', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(now);
}

function setConnectionStatus(state, title, detail) {
  connectionCard.classList.toggle('is-connected', state === 'connected');
  connectionCard.classList.toggle('is-error', state === 'error');
  connectionTitle.textContent = title;
  connectionDetail.textContent = detail;
}

async function getResponsePayload(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`The local server returned an unreadable response (${response.status}).`);
  }
}

async function readModels() {
  setConnectionStatus('checking', 'Connecting to your AI', 'Checking your local server…');
  try {
    const response = await fetch('/api/models');
    const payload = await getResponsePayload(response);
    if (!response.ok) {
      throw new Error(payload?.error?.message || `The local AI server returned ${response.status}.`);
    }

    const models = Array.isArray(payload?.data) ? payload.data : [];
    if (models.length === 0 || !models.some((model) => typeof model?.id === 'string')) {
      throw new Error('No models were returned by the local AI server.');
    }

    selectedModel = models.find((model) => typeof model?.id === 'string')?.id;
    modelLabel.textContent = selectedModel;
    chatInput.disabled = false;
    sendButton.disabled = false;
    suggestions.forEach((button) => { button.disabled = false; });
    setConnectionStatus('connected', 'Your local AI is ready', `${models.length} model${models.length === 1 ? '' : 's'} available`);
    chatInput.focus({ preventScroll: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not connect to your local AI.';
    setConnectionStatus('error', 'AI connection unavailable', message);
  }
}

function addMessage(role, text) {
  const article = document.createElement('article');
  article.className = `message ${role}-message`;

  const avatar = document.createElement('span');
  avatar.className = 'message-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = role === 'assistant' ? '✳' : 'Y';

  const content = document.createElement('div');
  content.className = 'message-content';
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  const time = document.createElement('time');
  time.className = 'message-time';
  time.textContent = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }).format(new Date());
  content.append(paragraph, time);
  article.append(avatar, content);
  messagesElement.append(article);
  messagesElement.scrollTop = messagesElement.scrollHeight;
}

function setBusy(busy) {
  isSending = busy;
  chatInput.disabled = busy || !selectedModel;
  sendButton.disabled = busy || !selectedModel;
  clearButton.disabled = busy;
  suggestions.forEach((button) => { button.disabled = busy || !selectedModel; });
  chatForm.setAttribute('aria-busy', String(busy));
}

async function sendMessage(text) {
  const message = text.trim();
  if (!message || isSending || !selectedModel) return;

  errorElement.hidden = true;
  errorElement.textContent = '';
  addMessage('user', message);
  chatInput.value = '';
  chatInput.style.height = 'auto';
  setBusy(true);

  const typing = document.createElement('article');
  typing.className = 'message assistant-message';
  typing.id = 'typing-indicator';
  const avatar = document.createElement('span');
  avatar.className = 'message-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = '✳';
  const dots = document.createElement('div');
  dots.className = 'typing-indicator';
  dots.setAttribute('aria-label', 'AI is responding');
  dots.innerHTML = '<span></span><span></span><span></span>';
  typing.append(avatar, dots);
  messagesElement.append(typing);
  messagesElement.scrollTop = messagesElement.scrollHeight;

  const nextConversation = [...conversation, { role: 'user', content: message }].slice(-40);
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: selectedModel, messages: nextConversation }),
    });
    const payload = await getResponsePayload(response);
    if (!response.ok) {
      throw new Error(payload?.error?.message || `The local AI server returned ${response.status}.`);
    }
    const answer = payload?.choices?.[0]?.message?.content;
    if (typeof answer !== 'string' || !answer.trim()) {
      throw new Error('The local AI returned an empty response.');
    }

    conversation = [...nextConversation, { role: 'assistant', content: answer }].slice(-40);
    addMessage('assistant', answer);
  } catch (error) {
    const messageText = error instanceof Error ? error.message : 'Could not get a reply from your local AI.';
    errorElement.textContent = messageText;
    errorElement.hidden = false;
    setConnectionStatus('error', 'Could not reach your AI', messageText);
  } finally {
    document.querySelector('#typing-indicator')?.remove();
    setBusy(false);
    chatInput.focus({ preventScroll: true });
  }
}

chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  sendMessage(chatInput.value);
});

chatInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

chatInput.addEventListener('input', () => {
  chatInput.style.height = 'auto';
  chatInput.style.height = `${Math.min(chatInput.scrollHeight, 120)}px`;
});

suggestions.forEach((button) => {
  button.disabled = true;
  button.addEventListener('click', () => sendMessage(button.dataset.prompt || ''));
});

clearButton.addEventListener('click', () => {
  conversation = [];
  messagesElement.replaceChildren();
  addMessage('assistant', 'Conversation cleared. What shall we explore next?');
  errorElement.hidden = true;
  errorElement.textContent = '';
  setConnectionStatus('connected', 'Your local AI is ready', selectedModel);
  chatInput.focus({ preventScroll: true });
});

updateClock();
window.setInterval(updateClock, 30_000);
readModels();
