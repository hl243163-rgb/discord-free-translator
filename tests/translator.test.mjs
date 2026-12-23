import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(import.meta.dirname, '..');

const DCTConfig = require(path.join(rootDir, 'shared', 'config.js'));
globalThis.DCTConfig = DCTConfig;
const DCTBackground = require(path.join(rootDir, 'background.js'));

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      handler(req, res, rawBody);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

test('manifest.json is valid MV3 and all referenced files & official API hosts exist', () => {
  const manifestPath = path.join(rootDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.host_permissions.includes('https://api.deepseek.com/*'));
  assert.ok(manifest.host_permissions.includes('https://api.siliconflow.cn/*'));
  assert.ok(manifest.host_permissions.includes('https://api-free.deepl.com/*'));
  assert.ok(fs.existsSync(path.join(rootDir, manifest.background.service_worker)));
  assert.ok(fs.existsSync(path.join(rootDir, manifest.action.default_popup)));

  for (const iconPath of Object.values(manifest.icons)) {
    const full = path.join(rootDir, iconPath);
    assert.ok(fs.existsSync(full), `Missing icon: ${iconPath}`);
    assert.ok(fs.statSync(full).size > 100, `Icon too small: ${iconPath}`);
  }

  for (const cs of manifest.content_scripts) {
    for (const f of [...(cs.js || []), ...(cs.css || [])]) {
      assert.ok(fs.existsSync(path.join(rootDir, f)), `Missing content script asset: ${f}`);
    }
  }
});

test('language normalization and engine mappings work across Google, Microsoft, and DeepL', () => {
  assert.equal(DCTConfig.normalizeLangCode('zh-Hans'), 'zh-CN');
  assert.equal(DCTConfig.normalizeLangCode('zh-Hant'), 'zh-TW');
  assert.equal(DCTConfig.normalizeLangCode('zh'), 'zh-CN');
  assert.equal(DCTConfig.normalizeLangCode('en-US'), 'en');
  assert.equal(DCTConfig.normalizeLangCode('vi'), 'vi');

  assert.equal(DCTConfig.getEngineLangCode('zh-CN', 'google'), 'zh-CN');
  assert.equal(DCTConfig.getEngineLangCode('zh-CN', 'microsoft'), 'zh-Hans');
  assert.equal(DCTConfig.getEngineLangCode('zh-CN', 'deepl'), 'ZH-HANS');
  assert.equal(DCTConfig.getEngineLangCode('zh-TW', 'deepl'), 'ZH-HANT');

  assert.equal(DCTConfig.isSameLanguage('zh-Hans', 'zh-CN'), true);
  assert.equal(DCTConfig.isSameLanguage('zh-CN', 'zh-TW'), false);
  assert.equal(DCTConfig.isSameLanguage('vi', 'zh-CN'), false);
  assert.equal(DCTConfig.isSameLanguage('en-GB', 'en'), true);
});

test('shouldSkipByHeuristic handles Vietnamese, Chinese, Japanese, URLs, and emojis accurately', () => {
  assert.equal(DCTConfig.shouldSkipByHeuristic('Đệt mợ, rau sống ngol choét', 'zh-CN', true).skip, false);
  assert.equal(DCTConfig.shouldSkipByHeuristic('ngon đét', 'zh-CN', true).skip, false);
  assert.equal(DCTConfig.shouldSkipByHeuristic('Làm tí rau sống đê', 'zh-CN', true).skip, false);

  assert.equal(DCTConfig.shouldSkipByHeuristic('今天晚上一起打游戏吗？', 'zh-CN', true).skip, true);
  assert.equal(DCTConfig.shouldSkipByHeuristic('今天晚上一起打游戏吗？', 'zh-CN', false).skip, false);
  assert.equal(DCTConfig.shouldSkipByHeuristic('今日の晩ご飯は美味しいですね', 'zh-CN', true).skip, false);

  assert.equal(DCTConfig.shouldSkipByHeuristic('https://discord.com/channels/123/456', 'zh-CN', true).skip, true);
  assert.equal(DCTConfig.shouldSkipByHeuristic('😂😂🔥', 'zh-CN', true).skip, true);
  assert.equal(DCTConfig.shouldSkipByHeuristic('123456', 'zh-CN', true).skip, true);
  assert.equal(DCTConfig.shouldSkipByHeuristic('???', 'zh-CN', true).skip, true);
});

test('API URL normalization and legacy v1.0.0 settings migration', () => {
  assert.equal(
    DCTConfig.normalizeCustomApiUrl('https://api.deepseek.com/v1'),
    'https://api.deepseek.com/v1/chat/completions'
  );
  assert.equal(
    DCTConfig.normalizeCustomApiUrl('https://api.deepseek.com'),
    'https://api.deepseek.com/v1/chat/completions'
  );
  assert.equal(
    DCTConfig.normalizeCustomApiUrl('https://open.bigmodel.cn/api/paas/v4'),
    'https://open.bigmodel.cn/api/paas/v4/chat/completions'
  );
  assert.equal(
    DCTConfig.normalizeCustomApiUrl('https://dashscope.aliyuncs.com/compatible-mode/v1'),
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
  );

  // DeepL auto-switches free vs pro endpoint based on ':fx' key suffix
  assert.equal(
    DCTConfig.normalizeDeepLUrl('https://api.deepl.com/v2/translate', 'abc-123:fx'),
    'https://api-free.deepl.com/v2/translate'
  );
  assert.equal(
    DCTConfig.normalizeDeepLUrl('https://api-free.deepl.com/v2/translate', 'pro-key-999'),
    'https://api.deepl.com/v2/translate'
  );

  // Legacy v1.0.0 migration
  const migrated = DCTConfig.mergeSettings({
    engine: 'custom',
    customApi: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-legacy', model: 'deepseek-chat' }
  });
  assert.equal(migrated.engine, 'api:deepseek');
  assert.equal(migrated.apiProfiles.deepseek.apiKey, 'sk-legacy');
  assert.equal(DCTConfig.getConfiguredApiProvider(migrated), 'deepseek');
});

test('DeepSeek OpenAI-compatible API adapter sends auth, strips <think> tags, and reports 402 balance error', async () => {
  await DCTBackground.clearAllCache();

  let lastReq = null;
  const mock = await startMockServer((req, res, rawBody) => {
    lastReq = {
      url: req.url,
      auth: req.headers.authorization,
      body: JSON.parse(rawBody)
    };
    if (req.headers.authorization === 'Bearer sk-empty-balance') {
      res.writeHead(402, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: '<think>Vietnamese slang analysis...</think>\n卧槽，这生菜也太好吃了吧！'
            }
          }
        ]
      })
    );
  });

  try {
    const settings = DCTConfig.mergeSettings({
      engine: 'api:deepseek',
      apiFallbackToFree: false,
      apiProfiles: {
        deepseek: {
          baseUrl: `${mock.url}/v1`,
          apiKey: 'sk-test-deepseek',
          model: 'deepseek-chat',
          systemPrompt: ''
        }
      }
    });

    const okRes = await DCTBackground.handleTranslateRequest(
      {
        text: 'Đệt mợ, rau sống ngol choét',
        targetLang: 'zh-CN',
        engineOverride: 'api:deepseek',
        forceRefresh: true,
        noFallback: true
      },
      settings
    );

    assert.equal(okRes.ok, true, okRes.error);
    assert.equal(okRes.engineUsed, 'api:deepseek');
    assert.equal(okRes.engineBadge, 'DS');
    assert.equal(okRes.translatedText, '卧槽，这生菜也太好吃了吧！');
    assert.equal(lastReq.url, '/v1/chat/completions');
    assert.equal(lastReq.auth, 'Bearer sk-test-deepseek');
    assert.equal(lastReq.body.model, 'deepseek-chat');
    assert.equal(lastReq.body.temperature, 0.2);

    // Verify deepseek-reasoner omits temperature
    const reasonerSettings = DCTConfig.mergeSettings(settings);
    reasonerSettings.apiProfiles.deepseek.model = 'deepseek-reasoner';
    await DCTBackground.handleTranslateRequest(
      {
        text: 'ngon đét',
        targetLang: 'zh-CN',
        engineOverride: 'api:deepseek',
        forceRefresh: true,
        noFallback: true
      },
      reasonerSettings
    );
    assert.equal('temperature' in lastReq.body, false);

    // Verify 402 Insufficient Balance produces clear Chinese message when noFallback=true
    const brokeSettings = DCTConfig.mergeSettings(settings);
    brokeSettings.apiProfiles.deepseek.apiKey = 'sk-empty-balance';
    const errRes = await DCTBackground.handleTranslateRequest(
      {
        text: 'test balance',
        targetLang: 'zh-CN',
        engineOverride: 'api:deepseek',
        forceRefresh: true,
        noFallback: true
      },
      brokeSettings
    );
    assert.equal(errRes.ok, false);
    assert.match(errRes.error, /余额不足.*402/);
  } finally {
    await mock.close();
  }
});

test('DeepL native API adapter sends DeepL-Auth-Key and parses translation + detected language', async () => {
  await DCTBackground.clearAllCache();

  let lastReq = null;
  const mock = await startMockServer((req, res, rawBody) => {
    lastReq = {
      url: req.url,
      auth: req.headers.authorization,
      body: JSON.parse(rawBody)
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        translations: [
          {
            detected_source_language: 'EN',
            text: '这把打得太漂亮了！'
          }
        ]
      })
    );
  });

  try {
    const settings = DCTConfig.mergeSettings({
      engine: 'api:deepl',
      apiProfiles: {
        deepl: {
          baseUrl: `${mock.url}/v2/translate`,
          apiKey: 'mock-key-123:fx'
        }
      }
    });

    const res = await DCTBackground.handleTranslateRequest(
      {
        text: 'What a clean play!',
        targetLang: 'zh-CN',
        engineOverride: 'api:deepl',
        forceRefresh: true,
        noFallback: true
      },
      settings
    );

    assert.equal(res.ok, true, res.error);
    assert.equal(res.engineUsed, 'api:deepl');
    assert.equal(res.engineBadge, 'DeepL');
    assert.equal(res.detectedLang, 'en');
    assert.equal(res.translatedText, '这把打得太漂亮了！');
    assert.equal(lastReq.auth, 'DeepL-Auth-Key mock-key-123:fx');
    assert.equal(lastReq.body.target_lang, 'ZH-HANS');
  } finally {
    await mock.close();
  }
});

test('live free translation engines and API auto-fallback work end-to-end', async () => {
  await DCTBackground.clearAllCache();

  // Direct Microsoft Edge no-auth check
  const msRes = await DCTBackground.handleTranslateRequest({
    text: 'Hello Discord! Free unlimited translation is live.',
    sourceLang: 'auto',
    targetLang: 'zh-CN',
    engineOverride: 'microsoft',
    forceRefresh: true
  });
  console.log('Microsoft Edge live result:', msRes);
  assert.equal(msRes.ok, true, `Microsoft Edge failed: ${msRes.error}`);
  assert.equal(msRes.engineUsed, 'microsoft');

  // API auto-fallback to free engine when API key is invalid & apiFallbackToFree=true
  const mock401 = await startMockServer((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  });

  try {
    const fallbackSettings = DCTConfig.mergeSettings({
      engine: 'api:deepseek',
      apiFallbackToFree: true,
      apiProfiles: {
        deepseek: {
          baseUrl: `${mock401.url}/v1`,
          apiKey: 'sk-bad-key',
          model: 'deepseek-chat'
        }
      }
    });

    const fbRes = await DCTBackground.handleTranslateRequest(
      {
        text: 'Good game everyone!',
        targetLang: 'zh-CN',
        engineOverride: 'api:deepseek',
        forceRefresh: true
      },
      fallbackSettings
    );
    console.log('API->Free fallback live result:', fbRes);
    assert.equal(fbRes.ok, true, `Fallback failed: ${fbRes.error}`);
    assert.equal(fbRes.fallbackFrom, 'DS');
    assert.ok(fbRes.translatedText.length > 0);
  } finally {
    await mock401.close();
  }
});
