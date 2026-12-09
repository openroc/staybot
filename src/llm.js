import config from './config.js';

export function llmConfigured() {
  return config.llm.provider === 'openai-compatible' && Boolean(config.llm.baseUrl);
}

function joinUrl(base, path) {
  const clean = base.replace(/\/+$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${clean}${suffix}`;
}

/**
 * Call an OpenAI-compatible chat endpoint (llama.cpp server, Ollama, LM Studio, vLLM, OpenAI...).
 * Never throws: failures are returned so the bot can fall back to retrieval-only answers.
 */
export async function chat({ system, messages, temperature, maxTokens, json = false }) {
  if (!llmConfigured()) {
    return { ok: false, error: 'llm_not_configured' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.llm.timeoutMs);
  const url = joinUrl(config.llm.baseUrl, 'chat/completions');

  try {
    const headers = { 'content-type': 'application/json' };
    if (config.llm.apiKey) headers.authorization = `Bearer ${config.llm.apiKey}`;

    const payloadMessages = [];
    if (system) payloadMessages.push({ role: 'system', content: system });
    for (const message of messages) payloadMessages.push(message);

    const body = {
      model: config.llm.model,
      messages: payloadMessages,
      temperature: temperature ?? config.llm.temperature,
      max_tokens: maxTokens ?? config.llm.maxTokens,
      stream: false,
    };
    if (json) body.response_format = { type: 'json_object' };

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      return { ok: false, error: `llm_http_${response.status}`, detail: detail.slice(0, 400) };
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((part) => part?.text || '').join('')
        : '';
    return { ok: true, text: text.trim(), usage: data?.usage || null };
  } catch (error) {
    const isAbort = error?.name === 'AbortError';
    return {
      ok: false,
      error: isAbort ? 'llm_timeout' : 'llm_request_failed',
      detail: String(error?.message || error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask the model for a single FAQ-style answer, constrained to the provided context.
 */
export async function answerWithContext({ question, context, language = 'en', extraInstructions = '' }) {
  const system = [
    'You are the AI concierge of a short-term rental. Answer the guest using ONLY the supplied CONTEXT.',
    'If the context does not contain the answer, say you need the host to confirm and offer to pass the question along.',
    'Never invent prices, availability, wifi passwords, addresses or policies.',
    'Keep replies under 120 words, friendly and concrete. Do not use markdown headings or bullet lists.',
    language === 'zh' ? 'Reply in Simplified Chinese.' : 'Reply in English.',
    extraInstructions,
  ].filter(Boolean).join(' ');

  return chat({
    system,
    messages: [
      { role: 'user', content: `CONTEXT:\n${context || '(no matching information)'}\n\nGUEST QUESTION: ${question}` },
    ],
  });
}
