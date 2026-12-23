/* global importScripts, chrome, DCTConfig */

if (typeof importScripts === 'function' && typeof DCTConfig === 'undefined') {
  importScripts('shared/config.js');
}

(function (root) {
  'use strict';

  const cfg = root.DCTConfig;
  const MAX_MEM_CACHE = 4000;
  const MAX_PERSISTED_CACHE = 1500;
  const MAX_CONCURRENT = 4;
  const FETCH_TIMEOUT_MS = 8000;
  const AI_TIMEOUT_MS = 28000;

  // In-memory LRU Map (insertion order tracks recency)
  const memCache = new Map();
  // Deduplicate concurrent identical requests
  const inFlight = new Map();

  // Simple concurrency limiter
  let activeRequests = 0;
  const requestQueue = [];

  // Cooldown timestamps when a free engine returns 429/network error
  let googleCooldownUntil = 0;
  let msCooldownUntil = 0;

  // Session stats
  let sessionTranslatedCount = 0;
  let sessionApiCalls = 0;
  let sessionCacheHits = 0;
  let cacheLoaded = false;
  let persistTimer = null;

  function buildCacheKey(engineId, sourceLang, targetLang, text, settings) {
    const parsed = cfg.parseEngineId(engineId);
    if (parsed.kind === 'api') {
      const prof = settings.apiProfiles?.[parsed.providerId] || {};
      const model = (prof.model || cfg.getApiProviderMeta(parsed.providerId).defaultModel || '').trim();
      const style = (prof.systemPrompt || '').trim() ? 'custom' : (settings.apiPromptStyle || 'casual');
      return `${parsed.engine}:${model}:${style}|${sourceLang || 'auto'}|${targetLang}|${text.trim()}`;
    }
    return `${parsed.engine}|${sourceLang || 'auto'}|${targetLang}|${text.trim()}`;
  }

  function getFromMemCache(key) {
    if (!memCache.has(key)) return null;
    const val = memCache.get(key);
    memCache.delete(key);
    memCache.set(key, val);
    return val;
  }

  function setMemCache(key, value) {
    if (memCache.has(key)) {
      memCache.delete(key);
    }
    memCache.set(key, value);
    while (memCache.size > MAX_MEM_CACHE) {
      const oldestKey = memCache.keys().next().value;
      memCache.delete(oldestKey);
    }
    schedulePersistCache();
  }

  async function ensureCacheLoaded() {
    if (cacheLoaded || typeof chrome === 'undefined' || !chrome.storage?.local) return;
    cacheLoaded = true;
    try {
      const res = await chrome.storage.local.get(cfg.STORAGE_KEYS.CACHE);
      const entries = res[cfg.STORAGE_KEYS.CACHE];
      if (Array.isArray(entries)) {
        for (const item of entries) {
          if (item && item.k && item.v && !memCache.has(item.k)) {
            memCache.set(item.k, item.v);
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  function schedulePersistCache() {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    if (persistTimer) return;
    persistTimer = setTimeout(async () => {
      persistTimer = null;
      try {
        const all = Array.from(memCache.entries());
        const tail = all.slice(-MAX_PERSISTED_CACHE).map(([k, v]) => ({ k, v }));
        await chrome.storage.local.set({ [cfg.STORAGE_KEYS.CACHE]: tail });
      } catch {
        // Storage quota or transient error; ignore safely
      }
    }, 2000);
  }

  async function clearAllCache() {
    memCache.clear();
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.remove(cfg.STORAGE_KEYS.CACHE);
    }
  }

  async function getSettings() {
    if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
      return cfg.mergeSettings({});
    }
    const stored = await chrome.storage.sync.get(cfg.STORAGE_KEYS.SETTINGS);
    return cfg.mergeSettings(stored[cfg.STORAGE_KEYS.SETTINGS]);
  }

  function enqueue(taskFn) {
    return new Promise((resolve, reject) => {
      requestQueue.push({ taskFn, resolve, reject });
      drainQueue();
    });
  }

  function drainQueue() {
    while (activeRequests < MAX_CONCURRENT && requestQueue.length > 0) {
      const next = requestQueue.shift();
      activeRequests++;
      Promise.resolve()
        .then(next.taskFn)
        .then(next.resolve, next.reject)
        .finally(() => {
          activeRequests--;
          drainQueue();
        });
    }
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, Object.assign({}, options, { signal: controller.signal }));
    } finally {
      clearTimeout(timer);
    }
  }

  // -------------------- Google Translate (Free) --------------------

  function parseGoogleGtxResponse(data) {
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      throw new Error('Google single 返回格式异常');
    }
    const translatedText = data[0]
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .trim();
    const detectedLang = typeof data[2] === 'string' ? cfg.normalizeLangCode(data[2]) : '';
    if (!translatedText) {
      throw new Error('Google single 返回译文为空');
    }
    return { translatedText, detectedLang, engineUsed: 'google', engineBadge: 'G' };
  }

  function parseGoogleDictResponse(data) {
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error('Google dict 接口返回格式异常');
    }
    if (Array.isArray(data[0])) {
      const translatedText = data
        .map((item) => (Array.isArray(item) && typeof item[0] === 'string' ? item[0] : ''))
        .join('')
        .trim();
      const detectedLang = typeof data[0][1] === 'string' ? cfg.normalizeLangCode(data[0][1]) : '';
      if (!translatedText) throw new Error('Google dict 接口返回译文为空');
      return { translatedText, detectedLang, engineUsed: 'google', engineBadge: 'G' };
    }
    if (typeof data[0] === 'string') {
      const translatedText = data.join('').trim();
      if (!translatedText) throw new Error('Google dict 接口返回译文为空');
      return { translatedText, detectedLang: '', engineUsed: 'google', engineBadge: 'G' };
    }
    throw new Error('Google dict 接口无法解析');
  }

  async function requestGoogleEndpoint(baseUrl, text, parser) {
    let resp;
    if (text.length <= 1200) {
      resp = await fetchWithTimeout(`${baseUrl}&q=${encodeURIComponent(text)}`, { method: 'GET' });
    } else {
      resp = await fetchWithTimeout(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: `q=${encodeURIComponent(text)}`
      });
    }
    if (!resp.ok) {
      const err = new Error(`HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    const data = await resp.json();
    return parser(data);
  }

  async function translateGoogle(text, sourceLang, targetLang) {
    const sl = encodeURIComponent(cfg.getEngineLangCode(sourceLang || 'auto', 'google'));
    const tl = encodeURIComponent(cfg.getEngineLangCode(targetLang, 'google'));

    const candidates = [
      {
        url: `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${sl}&tl=${tl}`,
        parser: parseGoogleDictResponse
      },
      {
        url: `https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex&sl=${sl}&tl=${tl}`,
        parser: parseGoogleDictResponse
      },
      {
        url: `https://translate.googleapis.com/translate_a/single?client=dict-chrome-ex&sl=${sl}&tl=${tl}&dt=t`,
        parser: parseGoogleGtxResponse
      },
      {
        url: `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&dt=t`,
        parser: parseGoogleGtxResponse
      }
    ];

    let allRateLimited = true;
    let consecutiveNetworkErrors = 0;
    const errors = [];
    for (const c of candidates) {
      try {
        return await requestGoogleEndpoint(c.url, text, c.parser);
      } catch (err) {
        if (err?.status !== 429) allRateLimited = false;
        errors.push(err?.message || String(err));
        if (!err?.status) {
          consecutiveNetworkErrors++;
          if (consecutiveNetworkErrors >= 2) break;
        }
      }
    }

    if (allRateLimited || consecutiveNetworkErrors >= 2) {
      googleCooldownUntil = Date.now() + 45000;
    }
    throw new Error(`Google 翻译请求失败 (${errors[0] || '未知错误'})`);
  }

  // -------------------- Microsoft Edge Translator (Free, No-Auth Direct Endpoint) --------------------

  function parseMicrosoftResponse(data) {
    if (!Array.isArray(data) || !data[0] || !Array.isArray(data[0].translations) || !data[0].translations[0]) {
      throw new Error('微软翻译返回格式异常');
    }
    const first = data[0];
    const translatedText = (first.translations[0].text || '').trim();
    const detectedLang = first.detectedLanguage?.language
      ? cfg.normalizeLangCode(first.detectedLanguage.language)
      : '';
    if (!translatedText) {
      throw new Error('微软翻译返回译文为空');
    }
    return { translatedText, detectedLang, engineUsed: 'microsoft', engineBadge: 'Edge' };
  }

  async function translateMicrosoft(text, sourceLang, targetLang) {
    const tl = cfg.getEngineLangCode(targetLang, 'microsoft');
    const sl = sourceLang && sourceLang !== 'auto' ? cfg.getEngineLangCode(sourceLang, 'microsoft') : '';
    const params = new URLSearchParams({
      from: sl,
      to: tl,
      isEnterpriseClient: 'false'
    });

    const url = `https://edge.microsoft.com/translate/translatetext?${params.toString()}`;
    const resp = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify([text])
    });

    if (resp.status === 429) {
      msCooldownUntil = Date.now() + 45000;
      const err = new Error('微软翻译触发频率限制 (429)');
      err.status = 429;
      throw err;
    }
    if (!resp.ok) {
      throw new Error(`微软翻译请求失败 (HTTP ${resp.status})`);
    }
    const data = await resp.json();
    return parseMicrosoftResponse(data);
  }

  // -------------------- API Providers: OpenAI-Compatible (DeepSeek, SiliconFlow, Gemini, OpenAI, Qwen, GLM, Ollama, Custom) --------------------

  function cleanLlmOutput(rawContent) {
    if (typeof rawContent !== 'string') return '';
    // Strip reasoning tags emitted by DeepSeek-R1 / local reasoning models
    const withoutThink = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    return withoutThink;
  }

  function formatApiHttpError(meta, status, model, rawBody) {
    let apiMsg = '';
    try {
      const parsed = JSON.parse(rawBody);
      apiMsg = parsed?.error?.message || parsed?.message || '';
    } catch {
      apiMsg = (rawBody || '').slice(0, 120);
    }

    if (status === 401) return `${meta.name}：API Key 无效或认证失败 (401)`;
    if (status === 402) return `${meta.name}：账户余额不足，请充值 (402)`;
    if (status === 403) return `${meta.name}：无访问权限或 Key 受限 (403)`;
    if (status === 404) return `${meta.name}：接口路径或模型「${model}」不存在 (404)`;
    if (status === 429) return `${meta.name}：触发速率限制 (429)`;
    if (status === 456) return `${meta.name}：免费额度已用完 (456)`;
    return `${meta.name}：请求失败 (HTTP ${status})${apiMsg ? `: ${apiMsg.slice(0, 120)}` : ''}`;
  }

  async function translateOpenAiCompatible(providerId, text, sourceLang, targetLang, settings) {
    const meta = cfg.getApiProviderMeta(providerId);
    const prof = settings.apiProfiles?.[providerId] || {};
    const endpoint = cfg.normalizeCustomApiUrl(prof.baseUrl || meta.defaultBaseUrl);
    const model = (prof.model || meta.defaultModel || '').trim();
    const apiKey = (prof.apiKey || '').trim();

    if (!endpoint) throw new Error(`请先在「API 接口」中填写 ${meta.name} 的 Base URL`);
    if (!model) throw new Error(`请先在「API 接口」中填写 ${meta.name} 的模型名称`);
    if (meta.requiresKey && !apiKey) {
      throw new Error(`请先在「API 接口」中填写 ${meta.name} 的 API Key`);
    }

    const targetInfo = cfg.getLanguageInfo(targetLang);
    const style = cfg.getPromptStyle(settings.apiPromptStyle);
    const systemPrompt = (prof.systemPrompt || '').trim() || style.buildPrompt(targetInfo);

    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const body = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text }
      ],
      max_tokens: Math.min(1200, Math.max(256, Math.ceil(text.length * 3)))
    };

    // Reasoning models (deepseek-reasoner, o1, o3) reject or ignore custom temperature
    if (!/^(?:o1|o3|deepseek-reasoner)/i.test(model)) {
      body.temperature = 0.2;
    }

    sessionApiCalls++;
    const resp = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      },
      AI_TIMEOUT_MS
    );

    if (!resp.ok) {
      let rawBody = '';
      try {
        rawBody = await resp.text();
      } catch {
        // ignore
      }
      const err = new Error(formatApiHttpError(meta, resp.status, model, rawBody));
      err.status = resp.status;
      throw err;
    }

    const data = await resp.json();
    const rawContent = data?.choices?.[0]?.message?.content;
    const translatedText = cleanLlmOutput(rawContent);
    if (!translatedText) {
      throw new Error(`${meta.name} 返回译文为空`);
    }

    return {
      translatedText,
      detectedLang: sourceLang && sourceLang !== 'auto' ? cfg.normalizeLangCode(sourceLang) : '',
      engineUsed: `api:${providerId}`,
      engineBadge: meta.shortBadge,
      providerId
    };
  }

  // -------------------- Native DeepL API (Free & Pro) --------------------

  function parseDeepLResponse(data) {
    const first = data?.translations?.[0];
    if (!first || typeof first.text !== 'string' || !first.text.trim()) {
      throw new Error('DeepL 返回译文为空');
    }
    return {
      translatedText: first.text.trim(),
      detectedLang: first.detected_source_language
        ? cfg.normalizeLangCode(first.detected_source_language)
        : '',
      engineUsed: 'api:deepl',
      engineBadge: 'DeepL',
      providerId: 'deepl'
    };
  }

  async function translateDeepL(text, sourceLang, targetLang, settings) {
    const meta = cfg.getApiProviderMeta('deepl');
    const prof = settings.apiProfiles?.deepl || {};
    const apiKey = (prof.apiKey || '').trim();
    if (!apiKey) {
      throw new Error('请先在「API 接口」中填写 DeepL API Key');
    }

    const endpoint = cfg.normalizeDeepLUrl(prof.baseUrl, apiKey);
    const body = {
      text: [text],
      target_lang: cfg.getEngineLangCode(targetLang, 'deepl')
    };
    if (sourceLang && sourceLang !== 'auto') {
      body.source_lang = cfg.getEngineLangCode(sourceLang, 'deepl').split('-')[0];
    }

    sessionApiCalls++;
    const resp = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          Authorization: `DeepL-Auth-Key ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      },
      AI_TIMEOUT_MS
    );

    if (!resp.ok) {
      let rawBody = '';
      try {
        rawBody = await resp.text();
      } catch {
        // ignore
      }
      const err = new Error(formatApiHttpError(meta, resp.status, 'deepl', rawBody));
      err.status = resp.status;
      throw err;
    }

    const data = await resp.json();
    return parseDeepLResponse(data);
  }

  // -------------------- Orchestrator & Failover --------------------

  async function dispatchFreeAuto(text, sourceLang, targetLang) {
    const now = Date.now();
    const order =
      googleCooldownUntil > now && msCooldownUntil <= now
        ? ['microsoft', 'google']
        : ['google', 'microsoft'];

    const errors = [];
    for (const candidate of order) {
      try {
        if (candidate === 'google') {
          return await translateGoogle(text, sourceLang, targetLang);
        }
        return await translateMicrosoft(text, sourceLang, targetLang);
      } catch (err) {
        errors.push(`${candidate}: ${err.message || err}`);
      }
    }
    throw new Error(`所有免费翻译引擎均暂时不可用 (${errors.join('；')})`);
  }

  async function dispatchEngine(engineId, text, sourceLang, targetLang, settings, noFallback = false) {
    const parsed = cfg.parseEngineId(engineId);

    if (parsed.kind === 'free') {
      if (parsed.engine === 'google') {
        return translateGoogle(text, sourceLang, targetLang);
      }
      if (parsed.engine === 'microsoft') {
        return translateMicrosoft(text, sourceLang, targetLang);
      }
      return dispatchFreeAuto(text, sourceLang, targetLang);
    }

    // API provider dispatch
    const meta = cfg.getApiProviderMeta(parsed.providerId);
    try {
      if (meta.protocol === 'deepl') {
        return await translateDeepL(text, sourceLang, targetLang, settings);
      }
      return await translateOpenAiCompatible(parsed.providerId, text, sourceLang, targetLang, settings);
    } catch (apiErr) {
      if (!noFallback && settings.apiFallbackToFree) {
        try {
          const fallback = await dispatchFreeAuto(text, sourceLang, targetLang);
          return Object.assign({}, fallback, {
            fallbackFrom: meta.shortBadge,
            fallbackReason: apiErr?.message || String(apiErr)
          });
        } catch {
          // If fallback also fails, surface the original API error
        }
      }
      throw apiErr;
    }
  }

  async function handleTranslateRequest(payload, settingsOverride) {
    await ensureCacheLoaded();

    const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
    if (!text) {
      return { ok: false, error: '空文本' };
    }

    const settings = settingsOverride ? cfg.mergeSettings(settingsOverride) : await getSettings();
    const engineId = payload.engineOverride || settings.engine || 'auto';
    const targetLang = cfg.normalizeLangCode(payload.targetLang || settings.targetLang || 'zh-CN');
    const sourceLang = cfg.normalizeLangCode(payload.sourceLang || 'auto') || 'auto';
    const forceRefresh = Boolean(payload.forceRefresh);
    const noFallback = Boolean(payload.noFallback);

    const key = buildCacheKey(engineId, sourceLang, targetLang, text, settings);
    if (!forceRefresh) {
      const cached = getFromMemCache(key);
      if (cached) {
        sessionCacheHits++;
        return Object.assign({ ok: true, cached: true }, cached);
      }
    }

    if (!forceRefresh && inFlight.has(key)) {
      return inFlight.get(key);
    }

    const promise = enqueue(async () => {
      const result = await dispatchEngine(engineId, text, sourceLang, targetLang, settings, noFallback);
      const sameLanguage =
        cfg.isSameLanguage(result.detectedLang, targetLang) ||
        cfg.normalizeComparableText(result.translatedText) === cfg.normalizeComparableText(text);

      const finalData = {
        translatedText: result.translatedText,
        detectedLang: result.detectedLang || '',
        engineUsed: result.engineUsed,
        engineBadge: result.engineBadge || '译',
        fallbackFrom: result.fallbackFrom || '',
        fallbackReason: result.fallbackReason || '',
        sameLanguage
      };

      // Don't poison API cache slot with a temporary fallback result
      if (!result.fallbackFrom) {
        setMemCache(key, finalData);
      }
      sessionTranslatedCount++;
      return Object.assign({ ok: true, cached: false }, finalData);
    }).catch((err) => ({
      ok: false,
      error: err?.message || String(err)
    }));

    inFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      inFlight.delete(key);
    }
  }

  // Register Chrome extension runtime listener
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== 'object') return false;

      if (message.type === 'TRANSLATE') {
        handleTranslateRequest(message.payload)
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
        return true;
      }

      if (message.type === 'TEST_TRANSLATE') {
        const started = Date.now();
        handleTranslateRequest(
          {
            text: message.payload?.text || 'Đệt mợ, rau sống ngol choét',
            sourceLang: 'auto',
            targetLang: message.payload?.targetLang || 'zh-CN',
            engineOverride: message.payload?.engine || 'auto',
            forceRefresh: true,
            noFallback: Boolean(message.payload?.noFallback)
          },
          message.payload?.settingsOverride
        )
          .then((res) => sendResponse(Object.assign({ elapsedMs: Date.now() - started }, res)))
          .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
        return true;
      }

      if (message.type === 'GET_STATS') {
        ensureCacheLoaded()
          .then(() => {
            sendResponse({
              ok: true,
              cacheSize: memCache.size,
              sessionCount: sessionTranslatedCount,
              apiCalls: sessionApiCalls,
              cacheHits: sessionCacheHits
            });
          })
          .catch(() =>
            sendResponse({
              ok: true,
              cacheSize: memCache.size,
              sessionCount: sessionTranslatedCount,
              apiCalls: sessionApiCalls,
              cacheHits: sessionCacheHits
            })
          );
        return true;
      }

      if (message.type === 'CLEAR_CACHE') {
        clearAllCache()
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
        return true;
      }

      return false;
    });
  }

  const DCTBackground = {
    parseGoogleGtxResponse,
    parseGoogleDictResponse,
    parseMicrosoftResponse,
    parseDeepLResponse,
    cleanLlmOutput,
    translateGoogle,
    translateMicrosoft,
    translateOpenAiCompatible,
    translateDeepL,
    handleTranslateRequest,
    clearAllCache
  };

  root.DCTBackground = DCTBackground;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DCTBackground;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
