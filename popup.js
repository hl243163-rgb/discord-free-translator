/* global chrome, DCTConfig */

(function () {
  'use strict';

  const cfg = globalThis.DCTConfig;
  let settings = cfg.mergeSettings({});
  let activeTabId = null;
  let pageContext = null;
  let selectedProviderId = 'deepseek';

  const els = {
    enabledToggle: document.getElementById('enabledToggle'),
    tabGeneralBtn: document.getElementById('tabGeneralBtn'),
    tabApiBtn: document.getElementById('tabApiBtn'),
    apiReadyDot: document.getElementById('apiReadyDot'),
    panelGeneral: document.getElementById('panelGeneral'),
    panelApi: document.getElementById('panelApi'),
    channelCard: document.getElementById('channelCard'),
    channelName: document.getElementById('channelName'),
    channelMeta: document.getElementById('channelMeta'),
    toggleChannelBtn: document.getElementById('toggleChannelBtn'),
    retranslateBtn: document.getElementById('retranslateBtn'),
    openInputBtn: document.getElementById('openInputBtn'),
    modeSelect: document.getElementById('modeSelect'),
    targetLangSelect: document.getElementById('targetLangSelect'),
    engineSelect: document.getElementById('engineSelect'),
    engineApiBanner: document.getElementById('engineApiBanner'),
    engineApiBannerText: document.getElementById('engineApiBannerText'),
    gotoApiConfigBtn: document.getElementById('gotoApiConfigBtn'),
    skipSameLangCheck: document.getElementById('skipSameLangCheck'),
    showBadgeCheck: document.getElementById('showBadgeCheck'),
    showHoverBtnCheck: document.getElementById('showHoverBtnCheck'),
    enableInputTransCheck: document.getElementById('enableInputTransCheck'),
    sendTargetLangSelect: document.getElementById('sendTargetLangSelect'),
    testBtn: document.getElementById('testBtn'),
    clearCacheBtn: document.getElementById('clearCacheBtn'),
    testOutput: document.getElementById('testOutput'),
    statsLine: document.getElementById('statsLine'),
    // API tab elements
    providerGrid: document.getElementById('providerGrid'),
    providerHint: document.getElementById('providerHint'),
    apiKeyInput: document.getElementById('apiKeyInput'),
    toggleKeyVisBtn: document.getElementById('toggleKeyVisBtn'),
    apiBaseUrlInput: document.getElementById('apiBaseUrlInput'),
    apiModelGroup: document.getElementById('apiModelGroup'),
    apiModelInput: document.getElementById('apiModelInput'),
    modelChips: document.getElementById('modelChips'),
    apiPromptStyleGroup: document.getElementById('apiPromptStyleGroup'),
    apiPromptStyleSelect: document.getElementById('apiPromptStyleSelect'),
    apiCustomPromptGroup: document.getElementById('apiCustomPromptGroup'),
    apiCustomPromptInput: document.getElementById('apiCustomPromptInput'),
    apiFallbackCheck: document.getElementById('apiFallbackCheck'),
    saveAndUseApiBtn: document.getElementById('saveAndUseApiBtn'),
    saveOnlyApiBtn: document.getElementById('saveOnlyApiBtn'),
    testApiBtn: document.getElementById('testApiBtn'),
    apiTestOutput: document.getElementById('apiTestOutput')
  };

  function switchTab(tabName) {
    const isApi = tabName === 'api';
    els.tabGeneralBtn.classList.toggle('active', !isApi);
    els.tabApiBtn.classList.toggle('active', isApi);
    els.panelGeneral.hidden = isApi;
    els.panelApi.hidden = !isApi;
  }

  function populateSelects() {
    els.targetLangSelect.innerHTML = '';
    for (const lang of cfg.LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = lang.label;
      els.targetLangSelect.appendChild(opt);
    }

    els.engineSelect.innerHTML = '';
    const freeGroup = document.createElement('optgroup');
    freeGroup.label = '免费引擎（无需 Key）';
    const apiGroup = document.createElement('optgroup');
    apiGroup.label = 'API 翻译接口（DeepSeek 等）';
    for (const eng of cfg.ENGINES) {
      const opt = document.createElement('option');
      opt.value = eng.id;
      opt.textContent = eng.label;
      if (eng.isApi) {
        apiGroup.appendChild(opt);
      } else {
        freeGroup.appendChild(opt);
      }
    }
    els.engineSelect.appendChild(freeGroup);
    els.engineSelect.appendChild(apiGroup);

    els.sendTargetLangSelect.innerHTML = '';
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = '自动匹配当前频道外语';
    els.sendTargetLangSelect.appendChild(autoOpt);
    for (const lang of cfg.LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = lang.label;
      els.sendTargetLangSelect.appendChild(opt);
    }

    els.apiPromptStyleSelect.innerHTML = '';
    for (const st of cfg.PROMPT_STYLES) {
      const opt = document.createElement('option');
      opt.value = st.id;
      opt.textContent = st.label;
      els.apiPromptStyleSelect.appendChild(opt);
    }
  }

  function renderProviderGrid() {
    els.providerGrid.innerHTML = '';
    for (const p of cfg.API_PROVIDERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `provider-pill${p.id === selectedProviderId ? ' active' : ''}`;
      const configured = cfg.isProviderConfigured(settings, p.id);
      const shortNames = {
        deepseek: 'DeepSeek',
        siliconflow: '硅基流动',
        gemini: 'Gemini',
        openai: 'OpenAI',
        qwen: '通义千问',
        zhipu: '智谱 GLM',
        deepl: 'DeepL',
        ollama: 'Ollama',
        custom: '自定义'
      };
      if (configured) {
        const dot = document.createElement('span');
        dot.className = 'p-dot';
        dot.title = '已配置';
        btn.appendChild(dot);
      }
      const label = document.createElement('span');
      label.textContent = shortNames[p.id] || p.shortBadge;
      btn.appendChild(label);
      btn.addEventListener('click', () => {
        selectedProviderId = p.id;
        els.apiTestOutput.hidden = true;
        renderProviderGrid();
        renderProviderForm();
      });
      els.providerGrid.appendChild(btn);
    }

    els.apiReadyDot.hidden = !cfg.getConfiguredApiProvider(settings);
  }

  function renderProviderForm() {
    const meta = cfg.getApiProviderMeta(selectedProviderId);
    const prof = settings.apiProfiles?.[selectedProviderId] || {};
    const isDeepL = meta.protocol === 'deepl';

    els.providerHint.textContent = `${meta.name}：${meta.docHint}`;
    els.apiKeyInput.value = prof.apiKey || '';
    els.apiKeyInput.placeholder = meta.keyPlaceholder || '输入 API Key';
    els.apiKeyInput.type = 'password';
    els.toggleKeyVisBtn.textContent = '显示';

    els.apiBaseUrlInput.value = prof.baseUrl || meta.defaultBaseUrl || '';
    els.apiBaseUrlInput.placeholder = meta.defaultBaseUrl || 'https://your-api.example.com/v1';

    els.apiModelGroup.hidden = isDeepL;
    els.apiPromptStyleGroup.hidden = isDeepL;
    els.apiCustomPromptGroup.hidden = isDeepL;

    if (!isDeepL) {
      els.apiModelInput.value = prof.model || meta.defaultModel || '';
      els.apiModelInput.placeholder = meta.defaultModel || '输入模型名';
      els.apiCustomPromptInput.value = prof.systemPrompt || '';
      els.apiPromptStyleSelect.value = settings.apiPromptStyle || 'casual';

      els.modelChips.innerHTML = '';
      for (const m of meta.models || []) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'model-chip';
        chip.textContent = m;
        chip.addEventListener('click', () => {
          els.apiModelInput.value = m;
        });
        els.modelChips.appendChild(chip);
      }
    }

    els.apiFallbackCheck.checked = settings.apiFallbackToFree;
  }

  function renderEngineApiBanner() {
    const parsed = cfg.parseEngineId(settings.engine);
    if (parsed.kind !== 'api') {
      els.engineApiBanner.hidden = true;
      return;
    }

    const meta = cfg.getApiProviderMeta(parsed.providerId);
    const configured = cfg.isProviderConfigured(settings, parsed.providerId);
    const prof = settings.apiProfiles?.[parsed.providerId] || {};
    els.engineApiBanner.hidden = false;

    if (configured) {
      els.engineApiBanner.className = 'api-status-banner ready';
      const detail = meta.protocol === 'deepl' ? meta.name : `${meta.name} · ${prof.model || meta.defaultModel}`;
      els.engineApiBannerText.textContent = `✓ 已就绪：${detail}`;
      els.gotoApiConfigBtn.textContent = '修改配置';
    } else {
      els.engineApiBanner.className = 'api-status-banner warn';
      els.engineApiBannerText.textContent = `⚠ ${meta.name} 尚未填写 API Key`;
      els.gotoApiConfigBtn.textContent = '去填写 Key →';
    }
  }

  function renderSettingsToUi() {
    els.enabledToggle.checked = settings.enabled;
    els.modeSelect.value = settings.mode;
    els.targetLangSelect.value = settings.targetLang;
    els.engineSelect.value = settings.engine;
    els.skipSameLangCheck.checked = settings.skipSameLang;
    els.showBadgeCheck.checked = settings.showBadge;
    els.showHoverBtnCheck.checked = settings.showHoverButton;
    els.enableInputTransCheck.checked = settings.enableInputTranslator;
    els.sendTargetLangSelect.value = settings.sendTargetLang || 'auto';

    renderEngineApiBanner();
    renderProviderGrid();
    renderProviderForm();
    renderChannelCard();
  }

  function renderChannelCard() {
    if (!pageContext || !pageContext.channelId) {
      els.channelCard.hidden = true;
      return;
    }
    els.channelCard.hidden = false;
    els.channelName.textContent = pageContext.channelName || 'Discord 频道';

    const active = cfg.isChannelActive(settings, pageContext.channelId);
    const domLang = pageContext.dominantLang ? cfg.getLanguageInfo(pageContext.dominantLang).label : '自动检测';
    els.channelMeta.textContent = `${active ? '自动翻译运行中' : '本频道已暂停'} · 频道外语：${domLang}`;

    if (active) {
      els.toggleChannelBtn.textContent = '暂停本频道';
      els.toggleChannelBtn.className = 'btn btn-sm btn-danger';
    } else {
      els.toggleChannelBtn.textContent = '启用本频道';
      els.toggleChannelBtn.className = 'btn btn-sm btn-primary';
    }
  }

  async function saveSettings() {
    await chrome.storage.sync.set({ [cfg.STORAGE_KEYS.SETTINGS]: settings });
    renderEngineApiBanner();
    renderProviderGrid();
    renderChannelCard();
  }

  function readCurrentProviderForm() {
    const meta = cfg.getApiProviderMeta(selectedProviderId);
    return {
      baseUrl: els.apiBaseUrlInput.value.trim() || meta.defaultBaseUrl,
      apiKey: els.apiKeyInput.value.trim(),
      model: meta.protocol === 'deepl' ? '' : (els.apiModelInput.value.trim() || meta.defaultModel),
      systemPrompt: meta.protocol === 'deepl' ? '' : els.apiCustomPromptInput.value.trim()
    };
  }

  async function ensureHostPermissionForProvider(providerId, profile) {
    const meta = cfg.getApiProviderMeta(providerId);
    const endpoint =
      meta.protocol === 'deepl'
        ? cfg.normalizeDeepLUrl(profile.baseUrl, profile.apiKey)
        : cfg.normalizeCustomApiUrl(profile.baseUrl || meta.defaultBaseUrl);

    const pattern = cfg.getOriginPattern(endpoint);
    if (!pattern) {
      return { ok: false, error: 'Base URL 格式无效，请以 https:// 或 http:// 开头' };
    }

    try {
      const has = await chrome.permissions.contains({ origins: [pattern] });
      if (has) return { ok: true };
      const granted = await chrome.permissions.request({ origins: [pattern] });
      if (!granted) {
        return { ok: false, error: `未授予访问 ${pattern} 的网络权限` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || '请求接口域名权限失败' };
    }
  }

  function showBoxMsg(el, text, isOk) {
    el.hidden = false;
    el.className = `test-output ${isOk ? 'ok' : 'err'}`;
    el.textContent = text;
  }

  async function refreshStats() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_STATS' });
      if (res && res.ok) {
        const apiNote = res.apiCalls > 0 ? ` · API 调用 ${res.apiCalls} 次` : '';
        const savedNote = res.cacheHits > 0 ? ` · 缓存省下 ${res.cacheHits} 次` : '';
        els.statsLine.textContent = `本地缓存 ${res.cacheSize} 条 · 本次翻译 ${res.sessionCount} 条${apiNote}${savedNote}`;
      }
    } catch {
      els.statsLine.textContent = '缓存统计暂不可用';
    }
  }

  async function queryActiveDiscordTab() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs && tabs[0];
      if (!tab || !tab.id || !tab.url || !/https:\/\/(?:ptb\.|canary\.)?discord\.com\//i.test(tab.url)) {
        return;
      }
      activeTabId = tab.id;
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_CONTEXT' });
      if (res && res.ok) {
        pageContext = res;
        renderChannelCard();
      }
    } catch {
      // ignore if tab needs reload
    }
  }

  async function persistApiProfile(switchEngineToThis) {
    const meta = cfg.getApiProviderMeta(selectedProviderId);
    const prof = readCurrentProviderForm();

    if (meta.requiresKey && !prof.apiKey) {
      showBoxMsg(els.apiTestOutput, `请先填写 ${meta.name} 的 API Key。`, false);
      els.apiKeyInput.focus();
      return;
    }

    const perm = await ensureHostPermissionForProvider(selectedProviderId, prof);
    if (!perm.ok) {
      showBoxMsg(els.apiTestOutput, perm.error, false);
      return;
    }

    settings.apiProfiles[selectedProviderId] = prof;
    settings.apiPromptStyle = els.apiPromptStyleSelect.value || 'casual';
    settings.apiFallbackToFree = els.apiFallbackCheck.checked;
    settings.preferredApiProvider = selectedProviderId;

    if (switchEngineToThis) {
      settings.engine = `api:${selectedProviderId}`;
      els.engineSelect.value = settings.engine;
    }

    await saveSettings();
    showBoxMsg(
      els.apiTestOutput,
      switchEngineToThis
        ? `✓ 已保存 ${meta.name} 并切换为当前默认翻译引擎！`
        : `✓ 已保存 ${meta.name} 配置，悬停消息译文时可点「${meta.shortBadge}精翻」按需调用。`,
      true
    );
  }

  function bindEvents() {
    els.tabGeneralBtn.addEventListener('click', () => switchTab('general'));
    els.tabApiBtn.addEventListener('click', () => switchTab('api'));

    els.gotoApiConfigBtn.addEventListener('click', () => {
      const parsed = cfg.parseEngineId(settings.engine);
      if (parsed.kind === 'api' && parsed.providerId) {
        selectedProviderId = parsed.providerId;
      }
      renderProviderGrid();
      renderProviderForm();
      switchTab('api');
      els.apiKeyInput.focus();
    });

    els.enabledToggle.addEventListener('change', async () => {
      settings.enabled = els.enabledToggle.checked;
      await saveSettings();
    });

    els.modeSelect.addEventListener('change', async () => {
      settings.mode = els.modeSelect.value;
      await saveSettings();
    });

    els.targetLangSelect.addEventListener('change', async () => {
      settings.targetLang = els.targetLangSelect.value;
      await saveSettings();
    });

    els.engineSelect.addEventListener('change', async () => {
      settings.engine = els.engineSelect.value;
      const parsed = cfg.parseEngineId(settings.engine);
      if (parsed.kind === 'api' && parsed.providerId) {
        selectedProviderId = parsed.providerId;
        settings.preferredApiProvider = parsed.providerId;
        renderProviderGrid();
        renderProviderForm();
      }
      await saveSettings();
    });

    els.skipSameLangCheck.addEventListener('change', async () => {
      settings.skipSameLang = els.skipSameLangCheck.checked;
      await saveSettings();
    });

    els.showBadgeCheck.addEventListener('change', async () => {
      settings.showBadge = els.showBadgeCheck.checked;
      await saveSettings();
    });

    els.showHoverBtnCheck.addEventListener('change', async () => {
      settings.showHoverButton = els.showHoverBtnCheck.checked;
      await saveSettings();
    });

    els.enableInputTransCheck.addEventListener('change', async () => {
      settings.enableInputTranslator = els.enableInputTransCheck.checked;
      await saveSettings();
    });

    els.sendTargetLangSelect.addEventListener('change', async () => {
      settings.sendTargetLang = els.sendTargetLangSelect.value;
      await saveSettings();
    });

    els.toggleKeyVisBtn.addEventListener('click', () => {
      const isHidden = els.apiKeyInput.type === 'password';
      els.apiKeyInput.type = isHidden ? 'text' : 'password';
      els.toggleKeyVisBtn.textContent = isHidden ? '隐藏' : '显示';
    });

    els.saveAndUseApiBtn.addEventListener('click', () => persistApiProfile(true));
    els.saveOnlyApiBtn.addEventListener('click', () => persistApiProfile(false));

    els.testApiBtn.addEventListener('click', async () => {
      const meta = cfg.getApiProviderMeta(selectedProviderId);
      const prof = readCurrentProviderForm();

      if (meta.requiresKey && !prof.apiKey) {
        showBoxMsg(els.apiTestOutput, `请先输入 ${meta.name} 的 API Key 再测试。`, false);
        els.apiKeyInput.focus();
        return;
      }

      const perm = await ensureHostPermissionForProvider(selectedProviderId, prof);
      if (!perm.ok) {
        showBoxMsg(els.apiTestOutput, perm.error, false);
        return;
      }

      els.testApiBtn.disabled = true;
      els.testApiBtn.textContent = `正在请求 ${meta.shortBadge} API...`;

      const draftSettings = cfg.mergeSettings(settings);
      draftSettings.apiProfiles[selectedProviderId] = prof;
      draftSettings.apiPromptStyle = els.apiPromptStyleSelect.value || 'casual';

      const sampleText =
        draftSettings.targetLang === 'en'
          ? '这波团战打得太猛了，兄弟们直接起飞！'
          : 'Đệt mợ, rau sống ngol choét!';

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'TEST_TRANSLATE',
          payload: {
            text: sampleText,
            targetLang: draftSettings.targetLang,
            engine: `api:${selectedProviderId}`,
            noFallback: true,
            settingsOverride: draftSettings
          }
        });
        if (res && res.ok) {
          showBoxMsg(
            els.apiTestOutput,
            `✓ [${res.engineBadge || meta.shortBadge} · ${res.elapsedMs}ms] ${res.translatedText}`,
            true
          );
          refreshStats();
        } else {
          showBoxMsg(els.apiTestOutput, `✕ ${res?.error || 'API 测试失败'}`, false);
        }
      } catch (err) {
        showBoxMsg(els.apiTestOutput, `✕ 测试异常：${err?.message || err}`, false);
      } finally {
        els.testApiBtn.disabled = false;
        els.testApiBtn.textContent = '测试此 API 接口连通性（实测翻译）';
      }
    });

    els.toggleChannelBtn.addEventListener('click', async () => {
      if (!pageContext?.channelId) return;
      const cid = pageContext.channelId;
      const active = cfg.isChannelActive(settings, cid);
      if (settings.channelFilterMode === 'whitelist') {
        if (active) {
          settings.enabledChannels = settings.enabledChannels.filter((id) => id !== cid);
        } else if (!settings.enabledChannels.includes(cid)) {
          settings.enabledChannels.push(cid);
        }
      } else {
        if (active) {
          if (!settings.disabledChannels.includes(cid)) {
            settings.disabledChannels.push(cid);
          }
        } else {
          settings.disabledChannels = settings.disabledChannels.filter((id) => id !== cid);
        }
      }
      await saveSettings();
    });

    els.retranslateBtn.addEventListener('click', async () => {
      if (!activeTabId) return;
      try {
        await chrome.tabs.sendMessage(activeTabId, { type: 'RETRANSLATE_PAGE' });
        showBoxMsg(els.testOutput, '✓ 已触发重新翻译当前页面消息。', true);
      } catch {
        showBoxMsg(els.testOutput, '请先刷新 Discord 标签页后再试。', false);
      }
    });

    els.openInputBtn.addEventListener('click', async () => {
      if (!activeTabId) return;
      try {
        await chrome.tabs.sendMessage(activeTabId, { type: 'OPEN_INPUT_TRANSLATOR' });
        window.close();
      } catch {
        showBoxMsg(els.testOutput, '请先打开具体的 Discord 聊天频道后再试。', false);
      }
    });

    els.testBtn.addEventListener('click', async () => {
      els.testBtn.disabled = true;
      els.testBtn.textContent = '测试中...';

      const parsed = cfg.parseEngineId(settings.engine);
      if (parsed.kind === 'api') {
        const prof = settings.apiProfiles?.[parsed.providerId] || {};
        const perm = await ensureHostPermissionForProvider(parsed.providerId, prof);
        if (!perm.ok) {
          showBoxMsg(els.testOutput, perm.error, false);
          els.testBtn.disabled = false;
          els.testBtn.textContent = '测试当前引擎';
          return;
        }
      }

      const sampleText =
        settings.targetLang === 'en'
          ? '这套插件完全免费，支持 DeepSeek API 翻译！'
          : 'Đệt mợ, rau sống ngol choét!';

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'TEST_TRANSLATE',
          payload: {
            text: sampleText,
            targetLang: settings.targetLang,
            engine: settings.engine,
            noFallback: parsed.kind === 'api',
            settingsOverride: settings
          }
        });
        if (res && res.ok) {
          showBoxMsg(
            els.testOutput,
            `✓ [${res.engineBadge || res.engineUsed} · ${res.elapsedMs}ms] ${res.translatedText}`,
            true
          );
          refreshStats();
        } else {
          showBoxMsg(els.testOutput, `✕ 测试失败：${res?.error || '无法连接翻译接口'}`, false);
        }
      } catch (err) {
        showBoxMsg(els.testOutput, `✕ 测试异常：${err?.message || err}`, false);
      } finally {
        els.testBtn.disabled = false;
        els.testBtn.textContent = '测试当前引擎';
      }
    });

    els.clearCacheBtn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });
      showBoxMsg(els.testOutput, '✓ 本地翻译缓存已清空。', true);
      refreshStats();
    });
  }

  async function init() {
    populateSelects();
    const stored = await chrome.storage.sync.get(cfg.STORAGE_KEYS.SETTINGS);
    settings = cfg.mergeSettings(stored[cfg.STORAGE_KEYS.SETTINGS]);

    // Default the API tab selection to the active or preferred API provider (DeepSeek by default)
    const parsed = cfg.parseEngineId(settings.engine);
    selectedProviderId = parsed.providerId || settings.preferredApiProvider || 'deepseek';

    renderSettingsToUi();
    bindEvents();
    await Promise.all([refreshStats(), queryActiveDiscordTab()]);
  }

  init();
})();
