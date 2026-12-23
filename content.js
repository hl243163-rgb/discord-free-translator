/* global chrome, DCTConfig */

(function () {
  'use strict';

  if (window.__DCT_INITIALIZED__) return;
  window.__DCT_INITIALIZED__ = true;

  const cfg = globalThis.DCTConfig;
  let settings = cfg.mergeSanitizedSettings({});
  let currentUrl = location.href;
  let currentChannelId = cfg.extractChannelIdFromUrl(location.href);

  // WeakMap<HTMLElement, { lastText, targetLang, engine, status, boxEl, triggerEl, hiddenByUser, detectedLang, translatedText, requestSeq }>
  const messageStates = new WeakMap();
  // WeakSet avoids leaking detached Discord virtual-scroll DOM nodes
  const observedElements = new WeakSet();

  // Per-channel detected foreign language tally for smart reply translation
  const channelLangHistory = new Map(); // channelId -> Map<langCode, count>

  // Input translator state
  let inputFabEl = null;
  let inputPopoverEl = null;
  let inputPopoverOpen = false;
  let draftRequestSeq = 0;
  let lastFocusedChatEditor = null;
  let configSyncSeq = 0;

  let intersectionObserver = null;
  let mutationObserver = null;
  let scanTimer = null;

  // -------------------- Messaging & Sanitized Settings --------------------

  function sendRuntimeMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || '插件后台通信中断，请刷新页面' });
            return;
          }
          resolve(response || { ok: false, error: '无响应' });
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || '插件已更新，请刷新 Discord 页面' });
      }
    });
  }

  async function loadSettings() {
    const res = await sendRuntimeMessage({ type: 'GET_CONFIG' });
    if (res && res.ok && res.config) {
      settings = cfg.mergeSanitizedSettings(res.config);
      return true;
    }
    return false;
  }

  function isCurrentChannelActive() {
    return cfg.isChannelActive(settings, currentChannelId);
  }

  function getChannelDisplayName() {
    const h1 = document.querySelector('h1[class*="title_"], h2[class*="title_"]');
    if (h1 && h1.textContent && h1.textContent.trim()) {
      return h1.textContent.trim();
    }
    const titleParts = (document.title || '').split('|').map((s) => s.trim());
    if (titleParts.length >= 2) {
      return titleParts[1];
    }
    return currentChannelId ? `频道 ${currentChannelId.slice(-6)}` : '当前页面';
  }

  function recordChannelLanguage(channelId, detectedLang) {
    if (!channelId || !detectedLang || detectedLang === 'auto') return;
    if (cfg.isSameLanguage(detectedLang, settings.targetLang)) return;
    let map = channelLangHistory.get(channelId);
    if (!map) {
      map = new Map();
      channelLangHistory.set(channelId, map);
    }
    map.set(detectedLang, (map.get(detectedLang) || 0) + 1);
  }

  function getDominantChannelLanguage(channelId) {
    const map = channelLangHistory.get(channelId);
    if (!map || map.size === 0) return 'en';
    let bestLang = 'en';
    let bestCount = -1;
    for (const [lang, count] of map.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestLang = lang;
      }
    }
    return bestLang;
  }

  // -------------------- Discord Message DOM Helpers --------------------

  function isValidMessageContentEl(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (!el.id || !el.id.startsWith('message-content-')) return false;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (cls.includes('repliedTextContent')) return false;
    if (el.closest('[id^="message-reply-context-"]') || el.closest('[class*="repliedMessage"]')) {
      return false;
    }
    if (el.closest('[role="textbox"]') || el.isContentEditable) return false;
    return true;
  }

  function extractMessageText(contentEl) {
    const parts = [];

    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;

      const tag = node.tagName;
      const cls = typeof node.className === 'string' ? node.className : '';

      // Skip injected UI, timestamps, "(edited)" markers, code blocks, inline code, and spoilers
      if (
        cls.includes('dct-') ||
        tag === 'TIME' ||
        tag === 'PRE' ||
        cls.includes('edited_') ||
        cls.includes('timestamp_')
      ) {
        return;
      }

      if (tag === 'CODE' || cls.toLowerCase().includes('spoiler') || node.matches?.('[class*="spoiler"]')) {
        parts.push(' ');
        return;
      }

      if (tag === 'BR') {
        parts.push('\n');
        return;
      }

      if (tag === 'IMG') {
        if (cls.includes('emoji')) {
          parts.push(' ');
        }
        return;
      }

      if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        const text = (node.textContent || '').trim();
        if (!text || /^https?:\/\//i.test(text) || text === href) {
          parts.push(' ');
          return;
        }
      }

      for (const child of node.childNodes) {
        walk(child);
      }
    }

    walk(contentEl);

    return parts
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  function getOrCreateState(contentEl) {
    let st = messageStates.get(contentEl);
    if (!st) {
      st = {
        lastText: '',
        targetLang: '',
        engine: '',
        status: 'idle', // 'idle' | 'loading' | 'done' | 'skipped' | 'error'
        boxEl: null,
        triggerEl: null,
        hiddenByUser: false,
        detectedLang: '',
        translatedText: '',
        requestSeq: 0
      };
      messageStates.set(contentEl, st);
    }
    return st;
  }

  function resolveLiveMessageEl(msgId, fallbackEl) {
    if (msgId) {
      const live = document.getElementById(msgId);
      if (live && isValidMessageContentEl(live)) return live;
    }
    if (fallbackEl && fallbackEl.isConnected && isValidMessageContentEl(fallbackEl)) {
      return fallbackEl;
    }
    return null;
  }

  function removeTranslationBox(contentEl) {
    const st = messageStates.get(contentEl);
    if (st && st.boxEl) {
      st.boxEl.remove();
      st.boxEl = null;
    }
    const parent = contentEl?.parentElement;
    if (parent && contentEl.id) {
      const existing = parent.querySelector(`.dct-translation[data-dct-for="${CSS.escape(contentEl.id)}"]`);
      if (existing) existing.remove();
    }
  }

  function ensureTranslationBox(contentEl) {
    const st = getOrCreateState(contentEl);
    const parent = contentEl.parentElement;
    if (!parent) return null;

    if (st.boxEl && st.boxEl.isConnected) {
      return st.boxEl;
    }

    const existing = parent.querySelector(`.dct-translation[data-dct-for="${CSS.escape(contentEl.id)}"]`);
    if (existing) {
      st.boxEl = existing;
      return existing;
    }

    const box = document.createElement('div');
    box.className = 'dct-translation';
    box.dataset.dctFor = contentEl.id;
    parent.appendChild(box);
    st.boxEl = box;
    return box;
  }

  function shouldShowHoverTrigger() {
    return Boolean(settings.enabled && (settings.showHoverButton || settings.mode === 'manual'));
  }

  function ensureHoverTrigger(contentEl) {
    const st = getOrCreateState(contentEl);
    const parent = contentEl.parentElement;
    if (!parent) return;

    if (!shouldShowHoverTrigger()) {
      if (st.triggerEl) {
        st.triggerEl.remove();
        st.triggerEl = null;
      }
      const existing = parent.querySelector(`.dct-trigger-anchor[data-dct-for="${CSS.escape(contentEl.id)}"]`);
      if (existing) existing.remove();
      return;
    }

    if (st.triggerEl && st.triggerEl.isConnected) return;

    const li = contentEl.closest('li[id^="chat-messages-"]') || parent;
    const existingAnchor = li.querySelector(`.dct-trigger-anchor[data-dct-for="${CSS.escape(contentEl.id)}"]`);
    if (existingAnchor) {
      st.triggerEl = existingAnchor;
      return;
    }

    const anchor = document.createElement('div');
    anchor.className = 'dct-trigger-anchor';
    anchor.dataset.dctFor = contentEl.id;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dct-msg-trigger';
    btn.dataset.dctFor = contentEl.id;
    btn.title = '翻译 / 切换译文 (Discord 自由翻译)';
    btn.textContent = '译';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!settings.enabled) return;
      // Dynamically resolve live element by ID in case React re-mounted contentEl on message edit
      const liveEl = resolveLiveMessageEl(anchor.dataset.dctFor, null);
      if (!liveEl) return;
      const currentState = getOrCreateState(liveEl);
      if (currentState.boxEl && currentState.boxEl.isConnected && currentState.status === 'done') {
        currentState.hiddenByUser = true;
        currentState.requestSeq++;
        removeTranslationBox(liveEl);
        return;
      }
      currentState.hiddenByUser = false;
      translateMessageElement(liveEl, { manual: true, forceRefresh: currentState.status === 'error' });
    });

    anchor.appendChild(btn);
    parent.appendChild(anchor);
    st.triggerEl = anchor;
  }

  function renderLoadingBox(contentEl) {
    const box = ensureTranslationBox(contentEl);
    if (!box) return;
    box.className = 'dct-translation dct-loading';
    box.innerHTML = '<span class="dct-loading-dot"></span><span class="dct-loading-text">翻译中...</span>';
  }

  function renderTranslatedBox(contentEl, result) {
    const box = ensureTranslationBox(contentEl);
    if (!box) return;

    const msgId = contentEl.id;
    box.className = 'dct-translation dct-done';
    box.textContent = '';

    const body = document.createElement('div');
    body.className = 'dct-translation-body';

    if (settings.showBadge) {
      const badge = document.createElement('span');
      const isApiResult = typeof result.engineUsed === 'string' && result.engineUsed.startsWith('api:');
      badge.className = isApiResult ? 'dct-badge dct-badge-api' : 'dct-badge';
      const srcLabel = result.detectedLang ? cfg.getLanguageInfo(result.detectedLang).short : '';
      const engName =
        result.engineBadge ||
        (result.engineUsed === 'microsoft' ? 'Edge' : result.engineUsed === 'google' ? 'G' : 'AI');

      badge.textContent = isApiResult ? engName : srcLabel || engName;
      const fallbackNote = result.fallbackFrom
        ? ` · (${result.fallbackFrom} 失败已回退: ${result.fallbackReason || '网络异常'})`
        : '';
      badge.title = `源语言: ${result.detectedLang || '自动'} · 引擎: ${engName}${result.cached ? ' (缓存)' : ''}${fallbackNote}`;
      body.appendChild(badge);
    }

    const textSpan = document.createElement('span');
    textSpan.className = 'dct-translation-text';
    textSpan.textContent = result.translatedText;
    body.appendChild(textSpan);

    const actions = document.createElement('span');
    actions.className = 'dct-actions';

    // Copy button
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'dct-action-btn';
    copyBtn.title = '复制译文';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(result.translatedText);
        copyBtn.textContent = '已复制';
        setTimeout(() => {
          copyBtn.textContent = '复制';
        }, 1200);
      } catch {
        copyBtn.textContent = '失败';
      }
    });

    // Optional on-demand AI refine button when user has a configured API provider while using free engine
    const configuredApiPid = cfg.getConfiguredApiProvider(settings);
    const isAlreadyThisApi = configuredApiPid && result.engineUsed === `api:${configuredApiPid}`;
    if (configuredApiPid && !isAlreadyThisApi) {
      const apiMeta = cfg.getApiProviderMeta(configuredApiPid);
      const aiBtn = document.createElement('button');
      aiBtn.type = 'button';
      aiBtn.className = 'dct-action-btn dct-action-ai';
      aiBtn.title = `使用 ${apiMeta.name} 重新精翻此条消息`;
      aiBtn.textContent = `${apiMeta.shortBadge}精翻`;
      aiBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const liveEl = resolveLiveMessageEl(msgId, contentEl);
        if (!liveEl) return;
        translateMessageElement(liveEl, {
          manual: true,
          forceRefresh: true,
          engineOverride: `api:${configuredApiPid}`,
          noFallback: true
        });
      });
      actions.appendChild(aiBtn);
    }

    // Re-translate button (switch free engine, or re-run current API engine)
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'dct-action-btn';
    const parsedCurrent = cfg.parseEngineId(settings.engine);
    retryBtn.title = parsedCurrent.kind === 'api' ? '重新翻译此条消息' : '切换免费引擎重新翻译';
    retryBtn.textContent = '重译';
    retryBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const liveEl = resolveLiveMessageEl(msgId, contentEl);
      if (!liveEl) return;
      const altEngine =
        parsedCurrent.kind === 'api'
          ? settings.engine
          : result.engineUsed === 'google'
            ? 'microsoft'
            : 'google';
      translateMessageElement(liveEl, {
        manual: true,
        forceRefresh: true,
        engineOverride: altEngine,
        noFallback: parsedCurrent.kind === 'api'
      });
    });

    // Hide button
    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'dct-action-btn';
    hideBtn.title = '隐藏此条译文';
    hideBtn.textContent = '×';
    hideBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const liveEl = resolveLiveMessageEl(msgId, contentEl);
      if (liveEl) {
        const st = getOrCreateState(liveEl);
        st.hiddenByUser = true;
        st.requestSeq++;
        removeTranslationBox(liveEl);
      } else {
        box.remove();
      }
    });

    actions.appendChild(copyBtn);
    actions.appendChild(retryBtn);
    actions.appendChild(hideBtn);

    box.appendChild(body);
    box.appendChild(actions);
  }

  function renderErrorBox(contentEl, errorMsg, retryOptions = {}) {
    const box = ensureTranslationBox(contentEl);
    if (!box) return;

    const msgId = contentEl.id;
    box.className = 'dct-translation dct-error';
    box.textContent = '';

    const msgSpan = document.createElement('span');
    msgSpan.className = 'dct-error-text';
    msgSpan.textContent = `翻译失败: ${errorMsg}`;

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'dct-retry-btn';
    retryBtn.textContent = '重试';
    retryBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const liveEl = resolveLiveMessageEl(msgId, contentEl);
      if (!liveEl) return;
      translateMessageElement(liveEl, {
        manual: true,
        forceRefresh: true,
        engineOverride: retryOptions.engineOverride || null,
        noFallback: Boolean(retryOptions.noFallback)
      });
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dct-action-btn';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭提示';
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const liveEl = resolveLiveMessageEl(msgId, contentEl);
      if (liveEl) {
        const st = getOrCreateState(liveEl);
        st.requestSeq++;
        removeTranslationBox(liveEl);
      } else {
        box.remove();
      }
    });

    box.appendChild(msgSpan);
    box.appendChild(retryBtn);
    box.appendChild(closeBtn);
  }

  // -------------------- Core Translation Flow --------------------

  async function translateMessageElement(contentEl, options = {}) {
    if (!contentEl || !contentEl.isConnected) return;
    if (!isValidMessageContentEl(contentEl)) return;
    if (!settings.enabled) return;

    const manual = Boolean(options.manual);
    const forceRefresh = Boolean(options.forceRefresh);
    const engineOverride = options.engineOverride || null;
    const noFallback = Boolean(options.noFallback);

    if (!manual) {
      if (!isCurrentChannelActive() || settings.mode !== 'auto') return;
    }

    const st = getOrCreateState(contentEl);
    if (!manual && st.hiddenByUser) return;

    const text = extractMessageText(contentEl);
    if (!text) {
      st.requestSeq++;
      removeTranslationBox(contentEl);
      st.status = 'skipped';
      st.lastText = '';
      return;
    }

    const effectiveEngine = engineOverride || settings.engine;

    if (
      !forceRefresh &&
      st.lastText === text &&
      st.targetLang === settings.targetLang &&
      st.engine === effectiveEngine &&
      (st.status === 'loading' || st.status === 'done' || st.status === 'skipped')
    ) {
      return;
    }

    if (!manual) {
      const check = cfg.shouldSkipByHeuristic(text, settings.targetLang, settings.skipSameLang);
      if (check.skip) {
        st.requestSeq++;
        st.lastText = text;
        st.targetLang = settings.targetLang;
        st.engine = effectiveEngine;
        st.status = 'skipped';
        removeTranslationBox(contentEl);
        return;
      }
    }

    const seq = ++st.requestSeq;
    const reqChannelId = currentChannelId;

    st.lastText = text;
    st.targetLang = settings.targetLang;
    st.engine = effectiveEngine;
    st.status = 'loading';

    let loadingShown = false;
    const loadingTimer = setTimeout(() => {
      if (st.requestSeq === seq && st.status === 'loading' && st.lastText === text && contentEl.isConnected) {
        loadingShown = true;
        renderLoadingBox(contentEl);
      }
    }, 180);

    const response = await sendRuntimeMessage({
      type: 'TRANSLATE',
      payload: {
        text,
        sourceLang: 'auto',
        targetLang: settings.targetLang,
        engineOverride: engineOverride || undefined,
        forceRefresh,
        noFallback,
        isAuto: !manual
      }
    });

    clearTimeout(loadingTimer);

    // Ensure message wasn't unmounted, superseded by a newer request/edit, or from a previous channel
    if (!contentEl.isConnected || st.requestSeq !== seq || st.lastText !== text) return;
    if (reqChannelId && currentChannelId && reqChannelId !== currentChannelId) return;

    if (!response || !response.ok) {
      st.status = 'error';
      renderErrorBox(contentEl, response?.error || '网络异常', {
        engineOverride,
        noFallback
      });
      return;
    }

    if (response.detectedLang) {
      st.detectedLang = response.detectedLang;
      recordChannelLanguage(reqChannelId, response.detectedLang);
    }

    if (!manual && settings.skipSameLang && response.sameLanguage) {
      st.status = 'skipped';
      if (loadingShown || st.boxEl) {
        removeTranslationBox(contentEl);
      }
      return;
    }

    st.status = 'done';
    st.translatedText = response.translatedText;
    renderTranslatedBox(contentEl, response);
  }

  // -------------------- Observers & SPA Scanning --------------------

  function registerMessageElement(contentEl) {
    if (!isValidMessageContentEl(contentEl)) return;

    ensureHoverTrigger(contentEl);

    if (!observedElements.has(contentEl)) {
      observedElements.add(contentEl);
      if (intersectionObserver) {
        intersectionObserver.observe(contentEl);
      }
    } else if (isCurrentChannelActive() && settings.mode === 'auto') {
      const st = messageStates.get(contentEl);
      const text = extractMessageText(contentEl);
      if (st && st.lastText && text && st.lastText !== text) {
        translateMessageElement(contentEl);
      }
    }
  }

  function scanVisibleMessages(forceRetranslate = false) {
    const nodes = document.querySelectorAll('[id^="message-content-"]');
    for (const el of nodes) {
      if (!isValidMessageContentEl(el)) continue;
      if (forceRetranslate) {
        const st = getOrCreateState(el);
        st.hiddenByUser = false;
        st.status = 'idle';
        st.lastText = '';
      }
      registerMessageElement(el);

      if (forceRetranslate && isCurrentChannelActive() && settings.mode === 'auto') {
        const rect = el.getBoundingClientRect();
        if (rect.bottom >= -200 && rect.top <= window.innerHeight + 200) {
          translateMessageElement(el);
        }
      }
    }
    syncInputTranslatorVisibility();
  }

  function clearAllInjectedTranslations() {
    document.querySelectorAll('.dct-translation').forEach((node) => node.remove());
    document.querySelectorAll('[id^="message-content-"]').forEach((el) => {
      const st = messageStates.get(el);
      if (st) {
        st.requestSeq++;
        st.boxEl = null;
        st.status = 'idle';
        st.lastText = '';
      }
    });
  }

  function removeAllHoverTriggers() {
    document.querySelectorAll('.dct-trigger-anchor').forEach((anchor) => anchor.remove());
    document.querySelectorAll('[id^="message-content-"]').forEach((el) => {
      const st = messageStates.get(el);
      if (st) {
        st.triggerEl = null;
      }
    });
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      checkUrlChange();
      scanVisibleMessages(false);
    }, 150);
  }

  function checkUrlChange() {
    if (location.href !== currentUrl) {
      currentUrl = location.href;
      currentChannelId = cfg.extractChannelIdFromUrl(currentUrl);
      closeInputPopover();
    }
  }

  function unobserveDetachedNode(node) {
    if (!intersectionObserver || !(node instanceof HTMLElement)) return;
    if (node.id && node.id.startsWith('message-content-') && !node.isConnected) {
      intersectionObserver.unobserve(node);
      return;
    }
    const nested = node.querySelectorAll?.('[id^="message-content-"]');
    if (nested && nested.length > 0) {
      for (const el of nested) {
        if (!el.isConnected) {
          intersectionObserver.unobserve(el);
        }
      }
    }
  }

  function setupObservers() {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target;
          if (!el.isConnected) {
            intersectionObserver.unobserve(el);
            continue;
          }
          if (!entry.isIntersecting) continue;
          if (isCurrentChannelActive() && settings.mode === 'auto') {
            translateMessageElement(el);
          }
        }
      },
      {
        root: null,
        rootMargin: '240px 0px',
        threshold: 0.01
      }
    );

    mutationObserver = new MutationObserver((mutations) => {
      let needsScan = false;
      for (const m of mutations) {
        if (m.type === 'childList') {
          if (m.removedNodes && m.removedNodes.length > 0) {
            for (const removed of m.removedNodes) {
              unobserveDetachedNode(removed);
            }
          }
          if (!needsScan) {
            for (const node of m.addedNodes) {
              if (!(node instanceof HTMLElement)) continue;
              if (node.className && typeof node.className === 'string' && node.className.includes('dct-')) {
                continue;
              }
              if (
                (node.id && node.id.startsWith('message-content-')) ||
                (node.id && node.id.startsWith('chat-messages-')) ||
                node.querySelector?.('[id^="message-content-"]') ||
                node.querySelector?.('[data-slate-editor="true"]')
              ) {
                needsScan = true;
                break;
              }
            }
          }
        } else if (m.type === 'characterData' && !needsScan) {
          const msgEl = m.target.parentElement?.closest?.('[id^="message-content-"]');
          if (msgEl && isValidMessageContentEl(msgEl)) {
            needsScan = true;
          }
        }
      }

      if (needsScan || location.href !== currentUrl) {
        scheduleScan();
      }
    });

    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  // -------------------- Input Box Outgoing Translator (Slate.js Safe) --------------------

  function isChatSlateEditor(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el.getAttribute('role') !== 'textbox' || el.getAttribute('data-slate-editor') !== 'true') {
      return false;
    }
    if (el.closest('[class*="searchBar"], [class*="search_"]')) return false;
    return true;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function findChatEditor() {
    // 1. Prefer currently focused Slate editor (supports Thread split-view accurately)
    const active = document.activeElement?.closest?.('div[role="textbox"][data-slate-editor="true"]');
    if (active && isChatSlateEditor(active) && isElementVisible(active)) {
      return active;
    }
    // 2. Prefer last focused Slate editor if still connected & visible
    if (lastFocusedChatEditor && isChatSlateEditor(lastFocusedChatEditor) && isElementVisible(lastFocusedChatEditor)) {
      return lastFocusedChatEditor;
    }
    // 3. Prefer visible chat form editors
    const formEditors = document.querySelectorAll('form[class*="form_"] div[role="textbox"][data-slate-editor="true"]');
    for (const ed of formEditors) {
      if (isChatSlateEditor(ed) && isElementVisible(ed)) return ed;
    }
    if (formEditors.length > 0) return formEditors[0];

    const fallback = document.querySelector('div[role="textbox"][data-slate-editor="true"]');
    return fallback && isChatSlateEditor(fallback) ? fallback : null;
  }

  function readEditorText(editor) {
    if (!editor) return '';
    const lines = [];
    const blocks = editor.querySelectorAll('[data-slate-node="element"]');
    if (blocks.length > 0) {
      blocks.forEach((blk) => {
        lines.push((blk.textContent || '').replace(/\uFEFF/g, ''));
      });
      return lines.join('\n').trim();
    }
    return (editor.textContent || '').replace(/\uFEFF/g, '').trim();
  }

  function waitNextRenderFrame() {
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => setTimeout(resolve, 0));
      } else {
        setTimeout(resolve, 16);
      }
    });
  }

  async function replaceEditorText(editor, newText) {
    if (!editor) return false;
    const expected = newText.trim();
    try {
      editor.focus();

      // Select all contents inside Slate editor
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);

      // Method 1: Synthetic paste event (works cleanly with Discord's Slate.js)
      const dt = new DataTransfer();
      dt.setData('text/plain', newText);
      const pasteEvent = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true
      });
      editor.dispatchEvent(pasteEvent);

      // Wait for Slate.js / React async commit before verifying so we don't duplicate via execCommand
      await waitNextRenderFrame();
      if (readEditorText(editor) === expected) {
        return true;
      }

      // Method 2: Fallback via execCommand insertText
      editor.focus();
      document.execCommand('selectAll', false, null);
      const inserted = document.execCommand('insertText', false, newText);
      await waitNextRenderFrame();
      if (inserted && readEditorText(editor) === expected) {
        return true;
      }
    } catch {
      // Fall through to clipboard fallback
    }
    return false;
  }

  function resolveSendTargetLang() {
    if (settings.sendTargetLang && settings.sendTargetLang !== 'auto') {
      return settings.sendTargetLang;
    }
    return getDominantChannelLanguage(currentChannelId);
  }

  function syncInputTranslatorVisibility() {
    const editor = findChatEditor();
    const shouldShow = Boolean(settings.enabled && settings.enableInputTranslator && editor);

    if (!shouldShow) {
      if (inputFabEl) inputFabEl.style.display = 'none';
      closeInputPopover();
      return;
    }

    if (!inputFabEl) {
      inputFabEl = document.createElement('button');
      inputFabEl.type = 'button';
      inputFabEl.className = 'dct-input-fab';
      inputFabEl.title = '翻译输入框中的草稿准备发送 (快捷键 Alt+T)';
      inputFabEl.innerHTML = '<span class="dct-fab-icon">译</span><span class="dct-fab-label">发消息翻译</span>';
      inputFabEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!settings.enabled || !settings.enableInputTranslator) return;
        if (inputPopoverOpen) {
          closeInputPopover();
        } else {
          openInputPopoverAndTranslate();
        }
      });
      document.body.appendChild(inputFabEl);
    }

    inputFabEl.style.display = 'inline-flex';
    positionInputControls();
  }

  function positionInputControls() {
    if (document.hidden || !settings.enabled || !settings.enableInputTranslator) return;
    const editor = findChatEditor();
    if (!editor || !inputFabEl) return;
    const form = editor.closest('form') || editor.parentElement;
    const rect = (form || editor).getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      inputFabEl.style.display = 'none';
      return;
    }
    inputFabEl.style.display = 'inline-flex';
    inputFabEl.style.right = `${Math.max(12, window.innerWidth - rect.right + 16)}px`;
    inputFabEl.style.bottom = `${Math.max(58, window.innerHeight - rect.top + 8)}px`;

    if (inputPopoverEl && inputPopoverOpen) {
      inputPopoverEl.style.right = `${Math.max(12, window.innerWidth - rect.right + 16)}px`;
      inputPopoverEl.style.bottom = `${Math.max(92, window.innerHeight - rect.top + 42)}px`;
    }
  }

  function closeInputPopover() {
    inputPopoverOpen = false;
    draftRequestSeq++;
    if (inputPopoverEl) {
      inputPopoverEl.remove();
      inputPopoverEl = null;
    }
  }

  async function openInputPopoverAndTranslate(customTargetLang) {
    if (!settings.enabled || !settings.enableInputTranslator) return false;
    const editor = findChatEditor();
    if (!editor) return false;

    const draft = readEditorText(editor);
    const chosenTarget = customTargetLang || resolveSendTargetLang();
    const dominantLang = getDominantChannelLanguage(currentChannelId);
    const dominantInfo = cfg.getLanguageInfo(dominantLang);

    closeInputPopover();
    inputPopoverOpen = true;

    const pop = document.createElement('div');
    pop.className = 'dct-input-popover';

    const header = document.createElement('div');
    header.className = 'dct-pop-header';

    const title = document.createElement('span');
    title.className = 'dct-pop-title';
    title.textContent = '发消息翻译';

    const select = document.createElement('select');
    select.className = 'dct-pop-select';

    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = `自动 (${dominantInfo.label})`;
    select.appendChild(autoOpt);

    for (const lang of cfg.LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = lang.label;
      select.appendChild(opt);
    }
    select.value = customTargetLang || settings.sendTargetLang || 'auto';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dct-pop-close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', closeInputPopover);

    header.appendChild(title);
    header.appendChild(select);
    header.appendChild(closeBtn);

    const status = document.createElement('div');
    status.className = 'dct-pop-status';

    const textarea = document.createElement('textarea');
    textarea.className = 'dct-pop-textarea';
    textarea.rows = 3;
    textarea.placeholder = '先在 Discord 输入框打字，再点击此按钮或按 Alt+T 翻译...';

    const footer = document.createElement('div');
    footer.className = 'dct-pop-footer';

    const insertBtn = document.createElement('button');
    insertBtn.type = 'button';
    insertBtn.className = 'dct-pop-btn dct-pop-btn-primary';
    insertBtn.textContent = '填入输入框';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'dct-pop-btn';
    copyBtn.textContent = '复制';

    const retranslateBtn = document.createElement('button');
    retranslateBtn.type = 'button';
    retranslateBtn.className = 'dct-pop-btn';
    retranslateBtn.textContent = '重新翻译';

    footer.appendChild(insertBtn);
    footer.appendChild(copyBtn);
    footer.appendChild(retranslateBtn);

    pop.appendChild(header);
    pop.appendChild(status);
    pop.appendChild(textarea);
    pop.appendChild(footer);
    document.body.appendChild(pop);

    inputPopoverEl = pop;
    positionInputControls();

    async function runDraftTranslation(force = false) {
      const reqSeq = ++draftRequestSeq;
      const reqChannelId = currentChannelId;
      const latestDraft = readEditorText(findChatEditor());
      if (!latestDraft) {
        status.textContent = '请先在底部 Discord 输入框输入想说的话，再点击「重新翻译」或按 Alt+T。';
        textarea.value = '';
        return;
      }
      const targetCode = select.value === 'auto' ? getDominantChannelLanguage(reqChannelId) : select.value;
      const targetInfo = cfg.getLanguageInfo(targetCode);
      status.textContent = `正在翻译为 ${targetInfo.label}...`;
      textarea.disabled = true;

      const res = await sendRuntimeMessage({
        type: 'TRANSLATE',
        payload: {
          text: latestDraft,
          sourceLang: 'auto',
          targetLang: targetCode,
          forceRefresh: force,
          isAuto: false
        }
      });

      // Drop stale response if popover was closed, channel changed, or a newer draft request ran
      if (reqSeq !== draftRequestSeq || !inputPopoverOpen || inputPopoverEl !== pop || currentChannelId !== reqChannelId) {
        return;
      }

      textarea.disabled = false;
      if (!res || !res.ok) {
        status.textContent = `翻译失败：${res?.error || '未知错误'}`;
        return;
      }

      textarea.value = res.translatedText;
      const engLabel =
        res.engineBadge ||
        (res.engineUsed === 'microsoft' ? 'Edge' : res.engineUsed === 'google' ? 'Google' : 'AI');
      status.textContent = `已翻译为 ${targetInfo.label} (${engLabel}) · 可编辑后填入发送`;
    }

    select.addEventListener('change', async () => {
      const nextLang = select.value;
      settings.sendTargetLang = nextLang;
      // Targeted message update instead of writing the entire settings blob from content script
      await sendRuntimeMessage({
        type: 'UPDATE_SEND_TARGET_LANG',
        payload: { sendTargetLang: nextLang }
      });
      runDraftTranslation(true);
    });

    insertBtn.addEventListener('click', async () => {
      const finalText = textarea.value.trim();
      if (!finalText) return;
      const ed = findChatEditor();
      const ok = await replaceEditorText(ed, finalText);
      if (ok) {
        closeInputPopover();
      } else {
        try {
          await navigator.clipboard.writeText(finalText);
          status.textContent = '已自动复制到剪贴板，请直接按 Ctrl+V 粘贴到输入框！';
        } catch {
          status.textContent = '无法自动写入输入框，请手动复制上方译文。';
        }
      }
    });

    copyBtn.addEventListener('click', async () => {
      const finalText = textarea.value.trim();
      if (!finalText) return;
      try {
        await navigator.clipboard.writeText(finalText);
        copyBtn.textContent = '已复制';
        setTimeout(() => {
          copyBtn.textContent = '复制';
        }, 1200);
      } catch {
        status.textContent = '复制失败，请手动选中复制。';
      }
    });

    retranslateBtn.addEventListener('click', () => runDraftTranslation(true));

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeInputPopover();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        insertBtn.click();
      }
    });

    if (draft) {
      runDraftTranslation(false);
    } else {
      status.textContent = `当前发送目标：${cfg.getLanguageInfo(chosenTarget).label}。请在底部输入框打字后按 Alt+T。`;
    }
    return true;
  }

  // -------------------- Keyboard Shortcuts & Focus Tracking --------------------

  function setupKeyboardShortcuts() {
    document.addEventListener(
      'focusin',
      (e) => {
        const target = e.target instanceof HTMLElement ? e.target : null;
        const editor = target?.closest?.('div[role="textbox"][data-slate-editor="true"]');
        if (editor && isChatSlateEditor(editor)) {
          lastFocusedChatEditor = editor;
          positionInputControls();
        }
      },
      true
    );

    window.addEventListener('keydown', (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 't') {
        if (!settings.enabled || !settings.enableInputTranslator) return;
        const editor = findChatEditor();
        if (!editor) return;
        e.preventDefault();
        openInputPopoverAndTranslate();
      } else if (e.key === 'Escape' && inputPopoverOpen) {
        closeInputPopover();
      }
    });

    window.addEventListener('resize', positionInputControls, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        checkUrlChange();
        positionInputControls();
      }
    });
  }

  // -------------------- Storage & Popup Listeners --------------------

  function applyUpdatedSettings(prev, next) {
    settings = next;

    const coreChanged =
      prev.targetLang !== settings.targetLang ||
      prev.engine !== settings.engine ||
      prev.skipSameLang !== settings.skipSameLang ||
      prev.showBadge !== settings.showBadge ||
      prev.apiPromptStyle !== settings.apiPromptStyle ||
      prev.preferredApiProvider !== settings.preferredApiProvider ||
      prev.apiConfigRevision !== settings.apiConfigRevision ||
      JSON.stringify(prev.apiProfiles) !== JSON.stringify(settings.apiProfiles);

    const wasActiveAuto = cfg.isChannelActive(prev, currentChannelId) && prev.mode === 'auto';
    const isActiveAuto = isCurrentChannelActive() && settings.mode === 'auto';

    if (!settings.enabled) {
      clearAllInjectedTranslations();
      removeAllHoverTriggers();
      syncInputTranslatorVisibility();
      return;
    }

    if (!isActiveAuto) {
      clearAllInjectedTranslations();
    } else if (coreChanged || !wasActiveAuto) {
      // Force re-translate visible messages on config changes OR when toggling channel/extension/auto back on
      if (coreChanged) {
        clearAllInjectedTranslations();
      }
      scanVisibleMessages(true);
    } else {
      scanVisibleMessages(false);
    }

    if (!shouldShowHoverTrigger()) {
      removeAllHoverTriggers();
    } else {
      scanVisibleMessages(false);
    }

    syncInputTranslatorVisibility();
  }

  function setupListeners() {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync' || !changes[cfg.STORAGE_KEYS.SETTINGS]) return;
      const seq = ++configSyncSeq;
      const prev = settings;
      sendRuntimeMessage({ type: 'GET_CONFIG' }).then((res) => {
        if (seq !== configSyncSeq || !res || !res.ok || !res.config) return;
        applyUpdatedSettings(prev, cfg.mergeSanitizedSettings(res.config));
      });
    });

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== 'object') return false;

      if (message.type === 'GET_PAGE_CONTEXT') {
        checkUrlChange();
        sendResponse({
          ok: true,
          channelId: currentChannelId,
          channelName: getChannelDisplayName(),
          channelActive: isCurrentChannelActive(),
          dominantLang: getDominantChannelLanguage(currentChannelId),
          translatedOnPage: document.querySelectorAll('.dct-translation.dct-done').length
        });
        return false;
      }

      if (message.type === 'RETRANSLATE_PAGE') {
        if (!settings.enabled) {
          sendResponse({ ok: false, error: '全局翻译开关已关闭' });
          return false;
        }
        clearAllInjectedTranslations();
        scanVisibleMessages(true);
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === 'OPEN_INPUT_TRANSLATOR') {
        if (!settings.enabled || !settings.enableInputTranslator) {
          sendResponse({ ok: false, error: '输入框翻译已关闭，请先开启全局开关与输入框翻译' });
          return false;
        }
        const editor = findChatEditor();
        if (!editor) {
          sendResponse({ ok: false, error: '当前页面未找到 Discord 输入框，请先进入频道' });
          return false;
        }
        openInputPopoverAndTranslate();
        sendResponse({ ok: true });
        return false;
      }

      return false;
    });
  }

  // -------------------- Bootstrap --------------------

  async function init() {
    await loadSettings();
    setupObservers();
    setupKeyboardShortcuts();
    setupListeners();
    scanVisibleMessages(false);
    // Periodic lightweight check for SPA route transitions & reposition input button (paused while hidden/disabled)
    setInterval(() => {
      if (document.hidden) return;
      checkUrlChange();
      if (!settings.enabled || !settings.enableInputTranslator) return;
      positionInputControls();
    }, 1200);
  }

  init();
})();
