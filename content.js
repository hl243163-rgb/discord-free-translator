/* global chrome, DCTConfig */

(function () {
  'use strict';

  if (window.__DCT_INITIALIZED__) return;
  window.__DCT_INITIALIZED__ = true;

  const cfg = globalThis.DCTConfig;
  let settings = cfg.mergeSettings({});
  let currentUrl = location.href;
  let currentChannelId = cfg.extractChannelIdFromUrl(location.href);

  // WeakMap<HTMLElement, { lastText, targetLang, engine, status, boxEl, triggerEl, hiddenByUser, detectedLang }>
  const messageStates = new WeakMap();
  const observedElements = new Set();

  // Per-channel detected foreign language tally for smart reply translation
  const channelLangHistory = new Map(); // channelId -> Map<langCode, count>

  // Input translator state
  let inputFabEl = null;
  let inputPopoverEl = null;
  let inputPopoverOpen = false;
  let lastDraftTranslation = '';

  let intersectionObserver = null;
  let mutationObserver = null;
  let scanTimer = null;

  // -------------------- Messaging & Settings --------------------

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
    try {
      const stored = await chrome.storage.sync.get(cfg.STORAGE_KEYS.SETTINGS);
      settings = cfg.mergeSettings(stored[cfg.STORAGE_KEYS.SETTINGS]);
    } catch {
      settings = cfg.mergeSettings({});
    }
  }

  function isCurrentChannelActive() {
    return cfg.isChannelActive(settings, currentChannelId);
  }

  function getChannelDisplayName() {
    // Discord usually sets title like "(1) Discord | #chat | Server Name" or "#chat" in header h1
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
    // Skip reply preview snippets (single-line quoted previews above messages)
    const cls = typeof el.className === 'string' ? el.className : '';
    if (cls.includes('repliedTextContent')) return false;
    if (el.closest('[id^="message-reply-context-"]') || el.closest('[class*="repliedMessage"]')) {
      return false;
    }
    // Skip active message editor textboxes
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

      // Skip injected UI, timestamps, "(edited)" markers, code blocks
      if (
        cls.includes('dct-') ||
        tag === 'TIME' ||
        tag === 'PRE' ||
        cls.includes('edited_') ||
        cls.includes('timestamp_')
      ) {
        return;
      }

      if (tag === 'BR') {
        parts.push('\n');
        return;
      }

      if (tag === 'IMG') {
        // Keep space separator around custom emojis without sending ":custom_emoji:"
        if (cls.includes('emoji')) {
          parts.push(' ');
        }
        return;
      }

      if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        const text = (node.textContent || '').trim();
        // Skip raw URLs; keep readable masked link labels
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
        translatedText: ''
      };
      messageStates.set(contentEl, st);
    }
    return st;
  }

  function removeTranslationBox(contentEl) {
    const st = messageStates.get(contentEl);
    if (st && st.boxEl) {
      st.boxEl.remove();
      st.boxEl = null;
    }
    // Also clean any orphan node keyed by this element's ID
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
    // Appending as last child of `contents_` places the translation directly under the
    // message text and above attachments/images while staying safe for React reconciliation.
    parent.appendChild(box);
    st.boxEl = box;
    return box;
  }

  function ensureHoverTrigger(contentEl) {
    const st = getOrCreateState(contentEl);
    const parent = contentEl.parentElement;
    if (!parent) return;

    const shouldShow = settings.showHoverButton || settings.mode === 'manual';
    if (!shouldShow) {
      if (st.triggerEl) {
        st.triggerEl.remove();
        st.triggerEl = null;
      }
      return;
    }

    if (st.triggerEl && st.triggerEl.isConnected) return;

    const li = contentEl.closest('li[id^="chat-messages-"]') || parent;
    if (li.querySelector(`.dct-trigger-anchor[data-dct-for="${CSS.escape(contentEl.id)}"]`)) return;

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
      const currentState = getOrCreateState(contentEl);
      if (currentState.boxEl && currentState.boxEl.isConnected && currentState.status === 'done') {
        currentState.hiddenByUser = true;
        removeTranslationBox(contentEl);
        return;
      }
      currentState.hiddenByUser = false;
      translateMessageElement(contentEl, { manual: true, forceRefresh: currentState.status === 'error' });
    });

    anchor.appendChild(btn);
    // Append zero-height relative anchor without modifying Discord's own `.contents_` position/classes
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

    // Optional on-demand AI refine button when user has a configured API key (e.g., DeepSeek) while using free engine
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
        translateMessageElement(contentEl, {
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
      const altEngine =
        parsedCurrent.kind === 'api'
          ? settings.engine
          : result.engineUsed === 'google'
            ? 'microsoft'
            : 'google';
      translateMessageElement(contentEl, {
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
      const st = getOrCreateState(contentEl);
      st.hiddenByUser = true;
      removeTranslationBox(contentEl);
    });

    actions.appendChild(copyBtn);
    actions.appendChild(retryBtn);
    actions.appendChild(hideBtn);

    box.appendChild(body);
    box.appendChild(actions);
  }

  function renderErrorBox(contentEl, errorMsg) {
    const box = ensureTranslationBox(contentEl);
    if (!box) return;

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
      translateMessageElement(contentEl, { manual: true, forceRefresh: true });
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dct-action-btn';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭提示';
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeTranslationBox(contentEl);
    });

    box.appendChild(msgSpan);
    box.appendChild(retryBtn);
    box.appendChild(closeBtn);
  }

  // -------------------- Core Translation Flow --------------------

  async function translateMessageElement(contentEl, options = {}) {
    if (!contentEl || !contentEl.isConnected) return;
    if (!isValidMessageContentEl(contentEl)) return;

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
      removeTranslationBox(contentEl);
      st.status = 'skipped';
      st.lastText = '';
      return;
    }

    const effectiveEngine = engineOverride || settings.engine;

    // Skip if already translated this exact text with current config
    if (
      !forceRefresh &&
      st.lastText === text &&
      st.targetLang === settings.targetLang &&
      st.engine === effectiveEngine &&
      (st.status === 'loading' || st.status === 'done' || st.status === 'skipped')
    ) {
      return;
    }

    // Fast heuristic skip for auto mode (manual clicks still allow forcing translation!)
    if (!manual) {
      const check = cfg.shouldSkipByHeuristic(text, settings.targetLang, settings.skipSameLang);
      if (check.skip) {
        st.lastText = text;
        st.targetLang = settings.targetLang;
        st.engine = effectiveEngine;
        st.status = 'skipped';
        removeTranslationBox(contentEl);
        return;
      }
    }

    st.lastText = text;
    st.targetLang = settings.targetLang;
    st.engine = effectiveEngine;
    st.status = 'loading';

    // Delay loading indicator slightly so instant cache hits don't flicker
    let loadingShown = false;
    const loadingTimer = setTimeout(() => {
      if (st.status === 'loading' && st.lastText === text && contentEl.isConnected) {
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
        noFallback
      }
    });

    clearTimeout(loadingTimer);

    // Ensure message wasn't unmounted or superseded by a newer edit while in-flight
    if (!contentEl.isConnected || st.lastText !== text) return;

    if (!response || !response.ok) {
      st.status = 'error';
      renderErrorBox(contentEl, response?.error || '网络异常');
      return;
    }

    if (response.detectedLang) {
      st.detectedLang = response.detectedLang;
      recordChannelLanguage(currentChannelId, response.detectedLang);
    }

    // If engine confirms message is already in target language, skip rendering in auto mode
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
      // Detect in-place edits of already observed visible messages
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
        st.boxEl = null;
        st.status = 'idle';
        st.lastText = '';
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
      // Reset stale observed references
      for (const el of Array.from(observedElements)) {
        if (!el.isConnected) {
          observedElements.delete(el);
          if (intersectionObserver) intersectionObserver.unobserve(el);
        }
      }
    }
  }

  function setupObservers() {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          if (!el.isConnected) {
            observedElements.delete(el);
            intersectionObserver.unobserve(el);
            continue;
          }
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
        } else if (m.type === 'characterData') {
          const msgEl = m.target.parentElement?.closest?.('[id^="message-content-"]');
          if (msgEl && isValidMessageContentEl(msgEl)) {
            needsScan = true;
          }
        }
        if (needsScan) break;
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

  function findChatEditor() {
    // Main Discord channel chat input (exclude search box or modal editors if possible)
    const formEditor = document.querySelector('form[class*="form_"] div[role="textbox"][data-slate-editor="true"]');
    if (formEditor) return formEditor;
    return document.querySelector('div[role="textbox"][data-slate-editor="true"]');
  }

  function readEditorText(editor) {
    if (!editor) return '';
    // Discord Slate editor renders text inside [data-slate-string="true"] spans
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

  function replaceEditorText(editor, newText) {
    if (!editor) return false;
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

      // Verify whether Slate accepted the pasted text
      const afterPaste = readEditorText(editor);
      if (afterPaste === newText.trim()) {
        return true;
      }

      // Method 2: Fallback via execCommand insertText
      document.execCommand('selectAll', false, null);
      const inserted = document.execCommand('insertText', false, newText);
      if (inserted && readEditorText(editor) === newText.trim()) {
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
    const shouldShow = Boolean(settings.enableInputTranslator && editor);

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
    const editor = findChatEditor();
    if (!editor || !inputFabEl) return;
    const form = editor.closest('form') || editor.parentElement;
    const rect = (form || editor).getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      inputFabEl.style.display = 'none';
      return;
    }
    inputFabEl.style.right = `${Math.max(12, window.innerWidth - rect.right + 16)}px`;
    inputFabEl.style.bottom = `${Math.max(58, window.innerHeight - rect.top + 8)}px`;

    if (inputPopoverEl && inputPopoverOpen) {
      inputPopoverEl.style.right = `${Math.max(12, window.innerWidth - rect.right + 16)}px`;
      inputPopoverEl.style.bottom = `${Math.max(92, window.innerHeight - rect.top + 42)}px`;
    }
  }

  function closeInputPopover() {
    inputPopoverOpen = false;
    if (inputPopoverEl) {
      inputPopoverEl.remove();
      inputPopoverEl = null;
    }
  }

  async function openInputPopoverAndTranslate(customTargetLang) {
    const editor = findChatEditor();
    if (!editor) return;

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
      const latestDraft = readEditorText(findChatEditor());
      if (!latestDraft) {
        status.textContent = '请先在底部 Discord 输入框输入想说的话，再点击「重新翻译」或按 Alt+T。';
        textarea.value = '';
        return;
      }
      const targetCode = select.value === 'auto' ? getDominantChannelLanguage(currentChannelId) : select.value;
      const targetInfo = cfg.getLanguageInfo(targetCode);
      status.textContent = `正在翻译为 ${targetInfo.label}...`;
      textarea.disabled = true;

      const res = await sendRuntimeMessage({
        type: 'TRANSLATE',
        payload: {
          text: latestDraft,
          sourceLang: 'auto',
          targetLang: targetCode,
          forceRefresh: force
        }
      });

      textarea.disabled = false;
      if (!res || !res.ok) {
        status.textContent = `翻译失败：${res?.error || '未知错误'}`;
        return;
      }

      lastDraftTranslation = res.translatedText;
      textarea.value = res.translatedText;
      const engLabel =
        res.engineBadge ||
        (res.engineUsed === 'microsoft' ? 'Edge' : res.engineUsed === 'google' ? 'Google' : 'AI');
      status.textContent = `已翻译为 ${targetInfo.label} (${engLabel}) · 可编辑后填入发送`;
    }

    select.addEventListener('change', async () => {
      settings.sendTargetLang = select.value;
      try {
        await chrome.storage.sync.set({ [cfg.STORAGE_KEYS.SETTINGS]: settings });
      } catch {
        // non-fatal
      }
      runDraftTranslation(true);
    });

    insertBtn.addEventListener('click', async () => {
      const finalText = textarea.value.trim();
      if (!finalText) return;
      const ed = findChatEditor();
      const ok = replaceEditorText(ed, finalText);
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
  }

  // -------------------- Keyboard Shortcuts --------------------

  function setupKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      // Alt + T: Open / trigger outgoing input translator
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 't') {
        if (!settings.enableInputTranslator) return;
        const editor = findChatEditor();
        if (!editor) return;
        e.preventDefault();
        openInputPopoverAndTranslate();
      } else if (e.key === 'Escape' && inputPopoverOpen) {
        closeInputPopover();
      }
    });

    window.addEventListener('resize', positionInputControls, { passive: true });
  }

  // -------------------- Storage & Popup Listeners --------------------

  function setupListeners() {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync' || !changes[cfg.STORAGE_KEYS.SETTINGS]) return;
      const prev = settings;
      settings = cfg.mergeSettings(changes[cfg.STORAGE_KEYS.SETTINGS].newValue);

      const coreChanged =
        prev.targetLang !== settings.targetLang ||
        prev.engine !== settings.engine ||
        prev.skipSameLang !== settings.skipSameLang ||
        prev.showBadge !== settings.showBadge ||
        prev.apiPromptStyle !== settings.apiPromptStyle ||
        prev.preferredApiProvider !== settings.preferredApiProvider ||
        JSON.stringify(prev.apiProfiles) !== JSON.stringify(settings.apiProfiles);

      const activeNow = isCurrentChannelActive();

      if (!activeNow || settings.mode === 'manual') {
        clearAllInjectedTranslations();
      } else if (coreChanged) {
        clearAllInjectedTranslations();
        scanVisibleMessages(true);
      } else {
        scanVisibleMessages(false);
      }

      // Sync hover button preference
      document.querySelectorAll('.dct-trigger-anchor').forEach((anchor) => {
        if (!settings.showHoverButton && settings.mode !== 'manual') {
          anchor.remove();
        }
      });
      if (settings.showHoverButton || settings.mode === 'manual') {
        scanVisibleMessages(false);
      }

      syncInputTranslatorVisibility();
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
        clearAllInjectedTranslations();
        scanVisibleMessages(true);
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === 'OPEN_INPUT_TRANSLATOR') {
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
    // Periodic lightweight check for SPA route transitions & reposition input button
    setInterval(() => {
      checkUrlChange();
      positionInputControls();
    }, 1200);
  }

  init();
})();
