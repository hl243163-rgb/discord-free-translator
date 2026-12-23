(function (root) {
  'use strict';

  const LANGUAGES = [
    { code: 'zh-CN', label: '简体中文', short: '中', google: 'zh-CN', microsoft: 'zh-Hans', deepl: 'ZH-HANS', englishName: 'Simplified Chinese' },
    { code: 'zh-TW', label: '繁體中文', short: '繁', google: 'zh-TW', microsoft: 'zh-Hant', deepl: 'ZH-HANT', englishName: 'Traditional Chinese' },
    { code: 'en', label: 'English (英语)', short: 'EN', google: 'en', microsoft: 'en', deepl: 'EN-US', englishName: 'English' },
    { code: 'vi', label: 'Tiếng Việt (越南语)', short: 'VI', google: 'vi', microsoft: 'vi', deepl: 'VI', englishName: 'Vietnamese' },
    { code: 'ja', label: '日本語 (日语)', short: 'JA', google: 'ja', microsoft: 'ja', deepl: 'JA', englishName: 'Japanese' },
    { code: 'ko', label: '한국어 (韩语)', short: 'KO', google: 'ko', microsoft: 'ko', deepl: 'KO', englishName: 'Korean' },
    { code: 'ru', label: 'Русский (俄语)', short: 'RU', google: 'ru', microsoft: 'ru', deepl: 'RU', englishName: 'Russian' },
    { code: 'fr', label: 'Français (法语)', short: 'FR', google: 'fr', microsoft: 'fr', deepl: 'FR', englishName: 'French' },
    { code: 'de', label: 'Deutsch (德语)', short: 'DE', google: 'de', microsoft: 'de', deepl: 'DE', englishName: 'German' },
    { code: 'es', label: 'Español (西班牙语)', short: 'ES', google: 'es', microsoft: 'es', deepl: 'ES', englishName: 'Spanish' },
    { code: 'pt', label: 'Português (葡萄牙语)', short: 'PT', google: 'pt', microsoft: 'pt', deepl: 'PT-BR', englishName: 'Portuguese' },
    { code: 'th', label: 'ไทย (泰语)', short: 'TH', google: 'th', microsoft: 'th', deepl: 'TH', englishName: 'Thai' },
    { code: 'id', label: 'Bahasa Indonesia (印尼语)', short: 'ID', google: 'id', microsoft: 'id', deepl: 'ID', englishName: 'Indonesian' },
    { code: 'ar', label: 'العربية (阿拉伯语)', short: 'AR', google: 'ar', microsoft: 'ar', deepl: 'AR', englishName: 'Arabic' }
  ];

  // Built-in API providers (each keeps its own saved key/url/model profile)
  const API_PROVIDERS = [
    {
      id: 'deepseek',
      name: 'DeepSeek 官方 API',
      shortBadge: 'DS',
      protocol: 'openai',
      defaultBaseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat',
      models: ['deepseek-chat', 'deepseek-reasoner'],
      requiresKey: true,
      keyPlaceholder: 'sk-xxxxxxxxxxxxxxxx',
      docHint: '推荐 deepseek-chat（V3），速度快、价格极低、非常懂外语聊天黑话与游戏缩写。'
    },
    {
      id: 'siliconflow',
      name: '硅基流动 SiliconFlow',
      shortBadge: 'SF',
      protocol: 'openai',
      defaultBaseUrl: 'https://api.siliconflow.cn/v1',
      defaultModel: 'deepseek-ai/DeepSeek-V3',
      models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-7B-Instruct', 'THUDM/glm-4-9b-chat'],
      requiresKey: true,
      keyPlaceholder: 'sk-xxxxxxxxxxxxxxxx',
      docHint: '国内直连极快，支持 DeepSeek-V3 以及 Qwen2.5-7B 等免费/低价模型。'
    },
    {
      id: 'gemini',
      name: 'Google Gemini API',
      shortBadge: 'Gemini',
      protocol: 'openai',
      defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      defaultModel: 'gemini-2.5-flash',
      models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'],
      requiresKey: true,
      keyPlaceholder: 'AIzaSy...',
      docHint: 'Google AI Studio 免费额度即可使用，东南亚语种（越南语/泰语）理解极佳。'
    },
    {
      id: 'openai',
      name: 'OpenAI / 兼容中转站',
      shortBadge: 'GPT',
      protocol: 'openai',
      defaultBaseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-4o-mini',
      models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano'],
      requiresKey: true,
      keyPlaceholder: 'sk-...',
      docHint: '支持官方 OpenAI 或任意 One-API / New-API 中转 Base URL。'
    },
    {
      id: 'qwen',
      name: '通义千问 DashScope',
      shortBadge: 'Qwen',
      protocol: 'openai',
      defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      defaultModel: 'qwen-turbo',
      models: ['qwen-turbo', 'qwen-plus', 'qwen-mt-turbo'],
      requiresKey: true,
      keyPlaceholder: 'sk-...',
      docHint: '阿里云百炼 OpenAI 兼容接口，国内直连稳定低延迟。'
    },
    {
      id: 'zhipu',
      name: '智谱清言 GLM',
      shortBadge: 'GLM',
      protocol: 'openai',
      defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      defaultModel: 'glm-4-flash',
      models: ['glm-4-flash', 'glm-4-air'],
      requiresKey: true,
      keyPlaceholder: '输入智谱 API Key',
      docHint: 'glm-4-flash 提供免费调用额度，国内直连无需代理。'
    },
    {
      id: 'deepl',
      name: 'DeepL API (Free / Pro)',
      shortBadge: 'DeepL',
      protocol: 'deepl',
      defaultBaseUrl: 'https://api-free.deepl.com/v2/translate',
      defaultModel: '',
      models: [],
      requiresKey: true,
      keyPlaceholder: 'xxxxxxxx-xxxx-xxxx-xxxx:fx',
      docHint: '以 :fx 结尾的 Key 自动走 api-free.deepl.com（每月免费 50 万字符），否则走 Pro。'
    },
    {
      id: 'ollama',
      name: '本地 Ollama（零费用隐私）',
      shortBadge: 'Ollama',
      protocol: 'openai',
      defaultBaseUrl: 'http://localhost:11434/v1',
      defaultModel: 'qwen2.5:7b',
      models: ['qwen2.5:7b', 'deepseek-r1:8b', 'gemma3:4b'],
      requiresKey: false,
      keyPlaceholder: '本地无需填写 Key（留空即可）',
      docHint: '需先启动本地 Ollama，如遇跨域请设置环境变量 OLLAMA_ORIGINS=*。'
    },
    {
      id: 'custom',
      name: '其他自定义 OpenAI 兼容接口',
      shortBadge: 'API',
      protocol: 'openai',
      defaultBaseUrl: '',
      defaultModel: '',
      models: [],
      requiresKey: false,
      keyPlaceholder: '按服务商要求填写 API Key',
      docHint: '兼容所有 /v1/chat/completions 格式的第三方大模型网关。'
    }
  ];

  const ENGINES = [
    { id: 'auto', label: '免费双引擎（Google 优先，容错微软）', badge: 'Auto', isApi: false },
    { id: 'google', label: 'Google 翻译（免费，无需 Key）', badge: 'Google', isApi: false },
    { id: 'microsoft', label: '微软 Edge 翻译（免费，无需 Key）', badge: 'Edge', isApi: false },
    { id: 'api:deepseek', label: 'API · DeepSeek（推荐 AI 精翻）', badge: 'DS', isApi: true, providerId: 'deepseek' },
    { id: 'api:siliconflow', label: 'API · 硅基流动 SiliconFlow', badge: 'SF', isApi: true, providerId: 'siliconflow' },
    { id: 'api:gemini', label: 'API · Google Gemini', badge: 'Gemini', isApi: true, providerId: 'gemini' },
    { id: 'api:openai', label: 'API · OpenAI / 兼容中转', badge: 'GPT', isApi: true, providerId: 'openai' },
    { id: 'api:qwen', label: 'API · 通义千问 DashScope', badge: 'Qwen', isApi: true, providerId: 'qwen' },
    { id: 'api:zhipu', label: 'API · 智谱 GLM', badge: 'GLM', isApi: true, providerId: 'zhipu' },
    { id: 'api:deepl', label: 'API · DeepL (Free/Pro)', badge: 'DeepL', isApi: true, providerId: 'deepl' },
    { id: 'api:ollama', label: 'API · 本地 Ollama', badge: 'Ollama', isApi: true, providerId: 'ollama' },
    { id: 'api:custom', label: 'API · 其他自定义兼容接口', badge: 'API', isApi: true, providerId: 'custom' }
  ];

  const PROMPT_STYLES = [
    {
      id: 'casual',
      label: '自然口语 + 游戏/网络黑话（推荐）',
      buildPrompt: (targetInfo) =>
        `You are an expert Discord chat translator. Translate the message naturally into ${targetInfo.englishName} (${targetInfo.label}). ` +
        'Accurately convey internet slang, Vietnamese/English/Japanese/Korean colloquialisms, gaming lingo, profanity tone, and abbreviations instead of translating word-for-word. ' +
        'Keep @mentions, emojis, and formatting intact. Output ONLY the translated text with zero explanations, quotes, or prefixes. ' +
        'If the message is already primarily in the target language, return it unchanged.'
    },
    {
      id: 'accurate',
      label: '精准直译（适合技术/公告频道）',
      buildPrompt: (targetInfo) =>
        `Translate the following Discord message accurately and faithfully into ${targetInfo.englishName} (${targetInfo.label}). ` +
        'Preserve technical terms, code identifiers, and structure. Output ONLY the translation without commentary or quotes. ' +
        'If the text is already in the target language, return it unchanged.'
    },
    {
      id: 'concise',
      label: '极简短句（刷屏快聊省字数）',
      buildPrompt: (targetInfo) =>
        `Translate this Discord chat message into concise, idiomatic ${targetInfo.englishName} (${targetInfo.label}). ` +
        'Keep it brief like real chat messages. Output ONLY the translated text.'
    }
  ];

  function createDefaultApiProfiles() {
    const map = {};
    for (const p of API_PROVIDERS) {
      map[p.id] = {
        baseUrl: p.defaultBaseUrl,
        apiKey: '',
        model: p.defaultModel,
        systemPrompt: ''
      };
    }
    return map;
  }

  const DEFAULT_SETTINGS = {
    enabled: true,
    mode: 'auto', // 'auto' | 'manual'
    engine: 'auto', // 'auto' | 'google' | 'microsoft' | 'api:<providerId>'
    targetLang: 'zh-CN',
    sendTargetLang: 'auto', // 'auto' or language code
    skipSameLang: true,
    showBadge: true,
    showHoverButton: true,
    enableInputTranslator: true,
    apiFallbackToFree: true, // If API fails / 429 / timeout, auto-fallback to free Google/Edge
    apiPromptStyle: 'casual', // 'casual' | 'accurate' | 'concise'
    preferredApiProvider: 'deepseek', // Used by on-hover "AI精翻" button when main engine is free
    channelFilterMode: 'blacklist', // 'blacklist' | 'whitelist'
    disabledChannels: [],
    enabledChannels: [],
    apiProfiles: createDefaultApiProfiles()
  };

  const STORAGE_KEYS = {
    SETTINGS: 'dct_settings_v1',
    CACHE: 'dct_cache_v1'
  };

  function getApiProviderMeta(providerId) {
    return API_PROVIDERS.find((p) => p.id === providerId) || API_PROVIDERS[API_PROVIDERS.length - 1];
  }

  function parseEngineId(engineId) {
    if (!engineId || typeof engineId !== 'string') {
      return { kind: 'free', engine: 'auto', providerId: null };
    }
    if (engineId === 'custom') {
      // Backwards compatibility with v1.0.0 settings
      return { kind: 'api', engine: 'api:deepseek', providerId: 'deepseek' };
    }
    if (engineId.startsWith('api:')) {
      const pid = engineId.slice(4);
      return { kind: 'api', engine: engineId, providerId: pid };
    }
    return { kind: 'free', engine: engineId, providerId: null };
  }

  function mergeSettings(raw) {
    const baseProfiles = createDefaultApiProfiles();
    const merged = Object.assign({}, DEFAULT_SETTINGS, raw || {});

    // Migrate v1.0.0 legacy customApi field cleanly if present
    if (raw && raw.customApi && typeof raw.customApi === 'object' && !raw.apiProfiles) {
      const legacyUrl = (raw.customApi.baseUrl || '').toLowerCase();
      const targetPid = legacyUrl.includes('deepseek')
        ? 'deepseek'
        : legacyUrl.includes('generativelanguage')
          ? 'gemini'
          : legacyUrl.includes('localhost:11434')
            ? 'ollama'
            : 'custom';
      baseProfiles[targetPid] = Object.assign({}, baseProfiles[targetPid], raw.customApi);
      if (merged.engine === 'custom') {
        merged.engine = `api:${targetPid}`;
        merged.preferredApiProvider = targetPid;
      }
    }

    const incomingProfiles = (raw && raw.apiProfiles) || {};
    merged.apiProfiles = {};
    for (const p of API_PROVIDERS) {
      merged.apiProfiles[p.id] = Object.assign({}, baseProfiles[p.id], incomingProfiles[p.id] || {});
    }

    if (merged.engine === 'custom') {
      merged.engine = 'api:deepseek';
    }

    merged.disabledChannels = Array.isArray(merged.disabledChannels) ? merged.disabledChannels : [];
    merged.enabledChannels = Array.isArray(merged.enabledChannels) ? merged.enabledChannels : [];
    return merged;
  }

  function isProviderConfigured(settings, providerId) {
    const meta = getApiProviderMeta(providerId);
    const prof = settings?.apiProfiles?.[providerId];
    if (!prof) return false;
    if (meta.protocol === 'deepl') {
      return Boolean((prof.apiKey || '').trim());
    }
    const hasUrl = Boolean((prof.baseUrl || meta.defaultBaseUrl || '').trim());
    const hasModel = Boolean((prof.model || meta.defaultModel || '').trim());
    const hasKey = !meta.requiresKey || Boolean((prof.apiKey || '').trim());
    return hasUrl && hasModel && hasKey;
  }

  function getConfiguredApiProvider(settings) {
    const parsed = parseEngineId(settings?.engine);
    if (parsed.kind === 'api' && isProviderConfigured(settings, parsed.providerId)) {
      return parsed.providerId;
    }
    if (settings?.preferredApiProvider && isProviderConfigured(settings, settings.preferredApiProvider)) {
      return settings.preferredApiProvider;
    }
    for (const p of API_PROVIDERS) {
      if (p.id === 'ollama') continue; // Don't assume local Ollama is running unless explicitly picked
      if (isProviderConfigured(settings, p.id)) return p.id;
    }
    return null;
  }

  function getPromptStyle(styleId) {
    return PROMPT_STYLES.find((s) => s.id === styleId) || PROMPT_STYLES[0];
  }

  function normalizeLangCode(code) {
    if (!code || typeof code !== 'string') return '';
    const trimmed = code.trim();
    const lower = trimmed.toLowerCase();
    if (lower === 'auto') return 'auto';
    if (lower === 'zh' || lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh-sg') return 'zh-CN';
    if (lower === 'zh-tw' || lower === 'zh-hant' || lower === 'zh-hk' || lower === 'zh-mo') return 'zh-TW';
    if (lower === 'iw') return 'he';
    if (lower === 'in') return 'id';
    if (lower.includes('-')) {
      const base = lower.split('-')[0];
      const exact = LANGUAGES.find((l) => l.code.toLowerCase() === lower);
      if (exact) return exact.code;
      return base;
    }
    return lower;
  }

  function getLanguageInfo(code) {
    const norm = normalizeLangCode(code);
    return (
      LANGUAGES.find((l) => l.code.toLowerCase() === norm.toLowerCase()) || {
        code: norm || 'unknown',
        label: norm ? norm.toUpperCase() : '未知',
        short: norm ? norm.slice(0, 2).toUpperCase() : '?',
        google: norm || 'en',
        microsoft: norm || 'en',
        deepl: (norm || 'EN').toUpperCase(),
        englishName: norm || 'English'
      }
    );
  }

  function getEngineLangCode(canonicalCode, engine) {
    if (!canonicalCode || canonicalCode === 'auto') return 'auto';
    const info = getLanguageInfo(canonicalCode);
    if (engine === 'microsoft') return info.microsoft;
    if (engine === 'deepl') return info.deepl;
    return info.google;
  }

  function isSameLanguage(detectedLang, targetLang) {
    const d = normalizeLangCode(detectedLang);
    const t = normalizeLangCode(targetLang);
    if (!d || !t || d === 'auto') return false;
    if (d === t) return true;
    if ((d === 'zh-CN' && t === 'zh-TW') || (d === 'zh-TW' && t === 'zh-CN')) {
      return false;
    }
    return d.split('-')[0] === t.split('-')[0];
  }

  function shouldSkipByHeuristic(text, targetLang, skipSameLang) {
    if (!text || typeof text !== 'string') return { skip: true, reason: 'empty' };

    const cleaned = text
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/<a?:[a-zA-Z0-9_~]+:\d+>/g, ' ')
      .replace(/<[@#][!&]?\d+>/g, ' ')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]/gu, ' ')
      .trim();

    if (!cleaned) return { skip: true, reason: 'non-text' };

    const letters = cleaned.match(/\p{L}/gu) || [];
    if (letters.length === 0) return { skip: true, reason: 'no-letters' };

    const hasNonAsciiLetter = letters.some((ch) => ch.charCodeAt(0) > 127);
    if (!hasNonAsciiLetter && letters.length < 2) {
      return { skip: true, reason: 'too-short' };
    }

    if (!skipSameLang) return { skip: false };

    const normTarget = normalizeLangCode(targetLang);

    const hanMatches = cleaned.match(/[\u4E00-\u9FFF\u3400-\u4DBF]/g) || [];
    const kanaMatches = cleaned.match(/[\u3040-\u30FF\u31F0-\u31FF]/g) || [];
    const hangulMatches = cleaned.match(/[\uAC00-\uD7AF\u1100-\u11FF]/g) || [];
    const latinMatches = cleaned.match(/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/g) || [];

    if (normTarget === 'zh-CN' || normTarget === 'zh-TW') {
      if (
        hanMatches.length > 0 &&
        kanaMatches.length === 0 &&
        hangulMatches.length === 0 &&
        hanMatches.length / letters.length >= 0.55 &&
        latinMatches.length < 10
      ) {
        return { skip: true, reason: 'already-chinese' };
      }
    } else if (normTarget === 'ko') {
      if (hangulMatches.length > 0 && hangulMatches.length / letters.length >= 0.65 && latinMatches.length < 10) {
        return { skip: true, reason: 'already-korean' };
      }
    } else if (normTarget === 'ja') {
      if (kanaMatches.length > 0 && (kanaMatches.length + hanMatches.length) / letters.length >= 0.65 && latinMatches.length < 10) {
        return { skip: true, reason: 'already-japanese' };
      }
    }

    return { skip: false };
  }

  function isChannelActive(settings, channelId) {
    if (!settings || !settings.enabled) return false;
    if (!channelId) return true;
    if (settings.channelFilterMode === 'whitelist') {
      return settings.enabledChannels.includes(channelId);
    }
    return !settings.disabledChannels.includes(channelId);
  }

  function extractChannelIdFromUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const match = url.match(/\/channels\/(?:@me|\d+)\/(\d+)/);
    return match ? match[1] : null;
  }

  function normalizeCustomApiUrl(baseUrl) {
    const trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
    if (/\/v\d+(?:beta\d*)?\/openai$/i.test(trimmed) || /\/v\d+$/i.test(trimmed) || /\/paas\/v\d+$/i.test(trimmed)) {
      return `${trimmed}/chat/completions`;
    }
    return `${trimmed}/v1/chat/completions`;
  }

  function normalizeDeepLUrl(baseUrl, apiKey) {
    const trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
    if (trimmed && !/^https:\/\/api(?:-free)?\.deepl\.com/i.test(trimmed)) {
      return /\/translate$/i.test(trimmed) ? trimmed : `${trimmed}/v2/translate`;
    }
    // Official DeepL free keys always end with ':fx'
    const isFreeKey = (apiKey || '').trim().endsWith(':fx');
    if (trimmed) {
      if (isFreeKey && trimmed.includes('api.deepl.com') && !trimmed.includes('api-free.deepl.com')) {
        return 'https://api-free.deepl.com/v2/translate';
      }
      if (!isFreeKey && apiKey && trimmed.includes('api-free.deepl.com')) {
        return 'https://api.deepl.com/v2/translate';
      }
      return /\/translate$/i.test(trimmed) ? trimmed : `${trimmed}/v2/translate`;
    }
    return isFreeKey
      ? 'https://api-free.deepl.com/v2/translate'
      : 'https://api.deepl.com/v2/translate';
  }

  function getOriginPattern(url) {
    try {
      const u = new URL(url);
      return `${u.protocol}//${u.host}/*`;
    } catch {
      return null;
    }
  }

  function normalizeComparableText(text) {
    return (text || '')
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, '')
      .trim();
  }

  const DCTConfig = {
    LANGUAGES,
    API_PROVIDERS,
    ENGINES,
    PROMPT_STYLES,
    DEFAULT_SETTINGS,
    STORAGE_KEYS,
    createDefaultApiProfiles,
    getApiProviderMeta,
    parseEngineId,
    mergeSettings,
    isProviderConfigured,
    getConfiguredApiProvider,
    getPromptStyle,
    normalizeLangCode,
    getLanguageInfo,
    getEngineLangCode,
    isSameLanguage,
    shouldSkipByHeuristic,
    isChannelActive,
    extractChannelIdFromUrl,
    normalizeCustomApiUrl,
    normalizeDeepLUrl,
    getOriginPattern,
    normalizeComparableText
  };

  root.DCTConfig = DCTConfig;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DCTConfig;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
