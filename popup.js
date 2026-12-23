/* global chrome, DCTConfig */

(function () {
  'use strict';

  const cfg = globalThis.DCTConfig;
  const BUILTIN_FREE_ORIGINS = new Set([
    'https://translate.googleapis.com/*',
    'https://clients5.google.com/*',
    'https://edge.microsoft.com/*'
  ]);

  let settings = cfg.mergeSettings({});
  let activeTabId = null;
  let pageContext = null;
  let selectedProviderId = 'deepseek';
  let bannerRenderSeq = 0;
  let bannerActionMode = 'config'; // 'config' | 'grant'
  let bannerPendingPattern = null;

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
    els.tabGeneralBtn.setAttribute('aria-selected', String(!isApi));
    els.tabApiBtn.setAttribute('aria-selected', String(isApi));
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

  function getProviderEndpoint(providerId, profile) {
    const meta = cfg.getApiProviderMeta(providerId);
    const prof = profile || {};
    return meta.protocol === 'deepl'
      ? cfg.normalizeDeepLUrl(prof.baseUrl, prof.apiKey)
      : cfg.normalizeCustomApiUrl(prof.baseUrl || meta.defaultBaseUrl);
  }

  async function checkHostPermission(pattern) {
    if (!pattern) return false;
    try {
      return await chrome.permissions.contains({ origins: [pattern] });
    } catch {
      return false;
    }
  }

  async function requestHostPermission(pattern, skipContainsCheck = false) {
    if (!pattern) {
      return { ok: false, error: 'Base URL 格式无效，请以 https:// 或本机 http://localhost 开头' };
    }
    try {
      if (!skipContainsCheck) {
        const has = await chrome.permissions.contains({ origins: [pattern] });
        if (has) return { ok: true, alreadyGranted: true };
      }
      const granted = await chrome.permissions.request({ origins: [pattern] });
      if (!granted) {
        return { ok: false, error: `未授予访问 ${pattern} 的网络权限` };
      }
      return { ok: true, alreadyGranted: false };
    } catch (err) {
      return { ok: false, error: err?.message || '请求接口域名权限失败' };
    }
  }

  async function revokeUnusedOriginPermission(oldPattern, newPattern) {
    if (!oldPattern || oldPattern === newPattern) return;
    if (BUILTIN_FREE_ORIGINS.has(oldPattern)) return;

    // Keep permission if any other configured provider still uses the same origin
    for (const p of cfg.API_PROVIDERS) {
      if (p.id === selectedProviderId) continue;
      if (!cfg.isProviderConfigured(settings, p.id)) continue;
      const otherEndpoint = getProviderEndpoint(p.id, settings.apiProfiles?.[p.id]);
      if (cfg.getOriginPattern(otherEndpoint) === oldPattern) {
        return;
      }
    }

    try {
      await chrome.permissions.remove({ origins: [oldPattern] });
    } catch {
      // Non-fatal: permission may not have been granted or may be required
    }
  }

  async function saveTempDraft(providerId, prof) {
    if (!chrome.storage?.session) return;
    try {
      await chrome.storage.session.set({
        [cfg.STORAGE_KEYS.POPUP_DRAFT]: { providerId, profile: prof, ts: Date.now() }
      });
    } catch {
      // ignore
    }
  }

  async function clearTempDraft() {
    if (!chrome.storage?.session) return;
    try {
      await chrome.storage.session.remove(cfg.STORAGE_KEYS.POPUP_DRAFT);
    } catch {
      // ignore
    }
  }

  async function consumeTempDraft() {
    if (!chrome.storage?.session) return null;
    try {
      const res = await chrome.storage.session.get(cfg.STORAGE_KEYS.POPUP_DRAFT);
      const draft = res && res[cfg.STORAGE_KEYS.POPUP_DRAFT];
      if (!draft || typeof draft !== 'object') return null;
      // Ignore stale drafts older than 10 minutes
      if (Date.now() - (draft.ts || 0) > 10 * 60 * 1000) {
        await clearTempDraft();
        return null;
      }
      return draft;
    } catch {
      return null;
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

  function renderProviderForm(draftOverride) {
    const meta = cfg.getApiProviderMeta(selectedProviderId);
    const prof = draftOverride || settings.apiProfiles?.[selectedProviderId] || {};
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

  async function renderEngineApiBanner() {
    const seq = ++bannerRenderSeq;
    const parsed = cfg.parseEngineId(settings.engine);
    if (parsed.kind !== 'api') {
      els.engineApiBanner.hidden = true;
      bannerActionMode = 'config';
      bannerPendingPattern = null;
      return;
    }

    const meta = cfg.getApiProviderMeta(parsed.providerId);
    const configured = cfg.isProviderConfigured(settings, parsed.providerId);
    const prof = settings.apiProfiles?.[parsed.providerId] || {};
    els.engineApiBanner.hidden = false;

    if (!configured) {
      bannerActionMode = 'config';
      bannerPendingPattern = null;
      els.engineApiBanner.className = 'api-status-banner warn';
      const missingKey = meta.requiresKey && !(prof.apiKey || '').trim();
      if (missingKey) {
        els.engineApiBannerText.textContent = `⚠ ${meta.name} 尚未填写 API Key`;
        els.gotoApiConfigBtn.textContent = '去填写 Key →';
      } else {
        els.engineApiBannerText.textContent = `⚠ ${meta.name} 尚未填写 Base URL 或模型名`;
        els.gotoApiConfigBtn.textContent = '去完善配置 →';
      }
      return;
    }

    const endpoint = getProviderEndpoint(parsed.providerId, prof);
    const urlCheck = cfg.validateApiEndpointUrl(endpoint);
    if (!urlCheck.ok) {
      bannerActionMode = 'config';
      bannerPendingPattern = null;
      els.engineApiBanner.className = 'api-status-banner warn';
      els.engineApiBannerText.textContent = `⚠ ${meta.name} Base URL 无效或非 HTTPS`;
      els.gotoApiConfigBtn.textContent = '修改配置 →';
      return;
    }

    const pattern = cfg.getOriginPattern(urlCheck.url);
    const hasPerm = await checkHostPermission(pattern);
    if (seq !== bannerRenderSeq) return;

    if (!hasPerm) {
      bannerActionMode = 'grant';
      bannerPendingPattern = pattern;
      els.engineApiBanner.className = 'api-status-banner warn';
      els.engineApiBannerText.textContent = `⚠ ${meta.name} 需授予域名访问权限 (${pattern})`;
      els.gotoApiConfigBtn.textContent = '立即授权';
      return;
    }

    bannerActionMode = 'config';
    bannerPendingPattern = null;
    els.engineApiBanner.className = 'api-status-banner ready';
    const detail = meta.protocol === 'deepl' ? meta.name : `${meta.name} · ${prof.model || meta.defaultModel}`;
    els.engineApiBannerText.textContent = `✓ 已就绪：${detail}`;
    els.gotoApiConfigBtn.textContent = '修改配置';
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

  async function saveGeneralSettings(outputEl = els.testOutput) {
    try {
      await cfg.saveSyncSettings(chrome.storage, settings);
      await renderEngineApiBanner();
      renderProviderGrid();
      renderChannelCard();
      return true;
    } catch (err) {
      showBoxMsg(outputEl, `✕ 保存设置失败：${err?.message || err}`, false);
      return false;
    }
  }

  async function saveApiSettings(outputEl = els.apiTestOutput) {
    try {
      await cfg.saveFullSettings(chrome.storage, settings);
      await renderEngineApiBanner();
      renderProviderGrid();
      renderChannelCard();
      return true;
    } catch (err) {
      showBoxMsg(outputEl, `✕ 保存 API 配置失败：${err?.message || err}`, false);
      return false;
    }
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
      if (!tab || !tab.id || !cfg.isDiscordUrl(tab.url)) {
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

    const endpoint = getProviderEndpoint(selectedProviderId, prof);
    const urlCheck = cfg.validateApiEndpointUrl(endpoint);
    if (!urlCheck.ok) {
      showBoxMsg(els.apiTestOutput, urlCheck.error, false);
      els.apiBaseUrlInput.focus();
      return;
    }

    if (meta.protocol !== 'deepl' && !prof.model) {
      showBoxMsg(els.apiTestOutput, `请先填写 ${meta.name} 的模型名称。`, false);
      els.apiModelInput.focus();
      return;
    }

    const prevProf = settings.apiProfiles?.[selectedProviderId] || {};
    const oldPattern = cfg.getOriginPattern(getProviderEndpoint(selectedProviderId, prevProf));
    const newPattern = cfg.getOriginPattern(urlCheck.url);

    // CRITICAL MV3 FIX: Persist API key/profile & settings BEFORE calling chrome.permissions.request()
    // so if Chrome closes the popup to show the native permission dialog, no configuration is lost!
    settings.apiProfiles[selectedProviderId] = prof;
    settings.apiPromptStyle = els.apiPromptStyleSelect.value || 'casual';
    settings.apiFallbackToFree = els.apiFallbackCheck.checked;
    settings.preferredApiProvider = selectedProviderId;

    if (switchEngineToThis) {
      settings.engine = `api:${selectedProviderId}`;
      els.engineSelect.value = settings.engine;
    }

    const saved = await saveApiSettings(els.apiTestOutput);
    if (!saved) return;
    await clearTempDraft();

    // Best-effort revoke unused previous optional host permission if base URL origin changed
    await revokeUnusedOriginPermission(oldPattern, newPattern);

    const hasPerm = await checkHostPermission(newPattern);
    if (!hasPerm) {
      showBoxMsg(els.apiTestOutput, `✓ 配置已保存，正在申请访问 ${newPattern} 的网络权限...`, true);
      const perm = await requestHostPermission(newPattern);
      await renderEngineApiBanner();
      if (!perm.ok) {
        showBoxMsg(
          els.apiTestOutput,
          `配置已保存，但${perm.error}。可在常规页点击「立即授权」重试。`,
          false
        );
        return;
      }
    }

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

    els.gotoApiConfigBtn.addEventListener('click', async () => {
      if (bannerActionMode === 'grant' && bannerPendingPattern) {
        const targetPattern = bannerPendingPattern;
        const perm = await requestHostPermission(targetPattern, true);
        await renderEngineApiBanner();
        if (perm.ok) {
          showBoxMsg(els.testOutput, `✓ 已授予 ${targetPattern} 网络访问权限。`, true);
        } else {
          showBoxMsg(els.testOutput, `✕ ${perm.error}`, false);
        }
        return;
      }

      const parsed = cfg.parseEngineId(settings.engine);
      if (parsed.kind === 'api' && parsed.providerId) {
        selectedProviderId = parsed.providerId;
      }
      renderProviderGrid();
      renderProviderForm();
      switchTab('api');
      const meta = cfg.getApiProviderMeta(selectedProviderId);
      if (meta.requiresKey) {
        els.apiKeyInput.focus();
      } else {
        els.apiBaseUrlInput.focus();
      }
    });

    els.enabledToggle.addEventListener('change', async () => {
      settings.enabled = els.enabledToggle.checked;
      await saveGeneralSettings();
    });

    els.modeSelect.addEventListener('change', async () => {
      settings.mode = els.modeSelect.value;
      await saveGeneralSettings();
    });

    els.targetLangSelect.addEventListener('change', async () => {
      settings.targetLang = els.targetLangSelect.value;
      await saveGeneralSettings();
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
      await saveGeneralSettings();
    });

    els.skipSameLangCheck.addEventListener('change', async () => {
      settings.skipSameLang = els.skipSameLangCheck.checked;
      await saveGeneralSettings();
    });

    els.showBadgeCheck.addEventListener('change', async () => {
      settings.showBadge = els.showBadgeCheck.checked;
      await saveGeneralSettings();
    });

    els.showHoverBtnCheck.addEventListener('change', async () => {
      settings.showHoverButton = els.showHoverBtnCheck.checked;
      await saveGeneralSettings();
    });

    els.enableInputTransCheck.addEventListener('change', async () => {
      settings.enableInputTranslator = els.enableInputTransCheck.checked;
      await saveGeneralSettings();
    });

    els.sendTargetLangSelect.addEventListener('change', async () => {
      settings.sendTargetLang = els.sendTargetLangSelect.value;
      await saveGeneralSettings();
    });

    els.apiPromptStyleSelect.addEventListener('change', async () => {
      settings.apiPromptStyle = els.apiPromptStyleSelect.value || 'casual';
      await saveGeneralSettings(els.apiTestOutput);
    });

    els.apiFallbackCheck.addEventListener('change', async () => {
      settings.apiFallbackToFree = els.apiFallbackCheck.checked;
      await saveGeneralSettings(els.apiTestOutput);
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

      const endpoint = getProviderEndpoint(selectedProviderId, prof);
      const urlCheck = cfg.validateApiEndpointUrl(endpoint);
      if (!urlCheck.ok) {
        showBoxMsg(els.apiTestOutput, urlCheck.error, false);
        els.apiBaseUrlInput.focus();
        return;
      }

      const pattern = cfg.getOriginPattern(urlCheck.url);
      const hasPerm = await checkHostPermission(pattern);
      if (!hasPerm) {
        // Preserve typed form in session storage in case Chrome closes popup during permission prompt
        await saveTempDraft(selectedProviderId, prof);
        const perm = await requestHostPermission(pattern);
        if (!perm.ok) {
          showBoxMsg(els.apiTestOutput, perm.error, false);
          return;
        }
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
      await saveGeneralSettings();
    });

    els.retranslateBtn.addEventListener('click', async () => {
      if (!activeTabId) return;
      try {
        const res = await chrome.tabs.sendMessage(activeTabId, { type: 'RETRANSLATE_PAGE' });
        if (res && res.ok) {
          showBoxMsg(els.testOutput, '✓ 已触发重新翻译当前页面消息。', true);
        } else {
          showBoxMsg(els.testOutput, res?.error || '未能触发重新翻译。', false);
        }
      } catch {
        showBoxMsg(els.testOutput, '请先刷新 Discord 标签页后再试。', false);
      }
    });

    els.openInputBtn.addEventListener('click', async () => {
      if (!activeTabId) return;
      try {
        const res = await chrome.tabs.sendMessage(activeTabId, { type: 'OPEN_INPUT_TRANSLATOR' });
        if (res && res.ok) {
          window.close();
        } else {
          showBoxMsg(els.testOutput, res?.error || '当前页面未找到 Discord 输入框，请先进入频道。', false);
        }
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
        const endpoint = getProviderEndpoint(parsed.providerId, prof);
        const urlCheck = cfg.validateApiEndpointUrl(endpoint);
        if (!urlCheck.ok) {
          showBoxMsg(els.testOutput, urlCheck.error, false);
          els.testBtn.disabled = false;
          els.testBtn.textContent = '测试当前引擎';
          return;
        }
        const pattern = cfg.getOriginPattern(urlCheck.url);
        const perm = await requestHostPermission(pattern);
        await renderEngineApiBanner();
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
      try {
        const res = await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });
        if (res && res.ok) {
          showBoxMsg(els.testOutput, '✓ 本地翻译缓存已清空。', true);
          refreshStats();
        } else {
          showBoxMsg(els.testOutput, `✕ 清空缓存失败：${res?.error || '未知错误'}`, false);
        }
      } catch (err) {
        showBoxMsg(els.testOutput, `✕ 清空缓存异常：${err?.message || err}`, false);
      }
    });
  }

  async function init() {
    populateSelects();
    try {
      settings = await cfg.loadFullSettings(chrome.storage);
    } catch {
      settings = cfg.mergeSettings({});
    }

    // Default the API tab selection to the active or preferred API provider (DeepSeek by default)
    const parsed = cfg.parseEngineId(settings.engine);
    selectedProviderId = parsed.providerId || settings.preferredApiProvider || 'deepseek';

    const pendingDraft = await consumeTempDraft();
    renderSettingsToUi();
    if (pendingDraft && pendingDraft.providerId && pendingDraft.profile) {
      selectedProviderId = pendingDraft.providerId;
      renderProviderGrid();
      renderProviderForm(pendingDraft.profile);
      switchTab('api');
      showBoxMsg(els.apiTestOutput, '已恢复授权前填写的 API 表单，请点击保存或重新测试。', true);
    }

    bindEvents();
    await Promise.all([refreshStats(), queryActiveDiscordTab()]);
  }

  init();
})();
