# Discord 自由翻译 (Free Discord Translator)

完全免费、无次数限制、无账号登录的 Discord 网页版实时双语翻译 Chrome/Edge 扩展。既支持 **免费 Google / 微软 Edge 双引擎**，也内置 **DeepSeek、硅基流动、Gemini、OpenAI、通义千问、智谱 GLM、DeepL、本地 Ollama** 等 API 翻译接口。

## 核心功能

- **免费双引擎自动容错（零费用无限次）**：默认采用 Google 翻译 + 微软 Edge 免鉴权翻译双引擎自动容错，无需注册、无需 API Key。
- **内置多款 API 翻译接口（首推 DeepSeek）**：
  - 支持 **DeepSeek 官方 API**（`deepseek-chat` 极其擅长翻译越南语/英语/日语网络黑话与游戏缩写）、**硅基流动 SiliconFlow**、**Google Gemini**、**OpenAI / 中转站**、**通义千问**、**智谱 GLM**、**DeepL (Free/Pro)**、**本地 Ollama** 及任意 OpenAI 兼容接口。
  - 每个服务商独立保存 API Key / Base URL / 模型名，切换不丢失配置。
  - 支持两种使用方式：
    1. **全程 API 翻译**：将 DeepSeek 设为默认引擎，所有消息自动 AI 精翻（配合本地持久化缓存大幅省 Token，且支持失败时自动回退免费引擎）。
    2. **零成本 + 悬停精翻混合模式**：平时保持免费 Google/Edge 自动翻译，在「API 接口」页填好 DeepSeek Key 点「仅保存(悬停精翻)」，遇到机翻看不懂的黑话消息，鼠标移到译文上点 **「DS精翻」** 即可单条调用 DeepSeek！
- **实时自动双语 & 可视区按需翻译**：新消息与滚动历史消息自动内嵌显示在原文下方，不遮挡图片与头像；自动跳过已是目标语言的消息、纯链接、纯表情和代码块。
- **发消息快捷翻译 (`Alt + T`)**：在底部输入框打完中文后，点击右下角「发消息翻译」或按 `Alt + T`，自动识别当前频道主要外语，一键翻译并填入输入框准备发送。

## 安装与更新步骤（Chrome / Edge / Brave）

1. 在浏览器扩展管理页面先关闭或移除旧的收费插件（如「自动 Discord 翻译器」）。
2. 地址栏打开 `chrome://extensions/`（Edge 为 `edge://extensions/`），开启右上角 **开发者模式**。
3. 下载本仓库代码（点右上角 **Code → Download ZIP** 解压，或 `git clone` 到本地）。
4. 在扩展管理页面点击 **加载已解压的扩展程序**，选择解压后的仓库根目录（包含 `manifest.json` 的文件夹）。  
   （若此前已加载过本扩展，更新代码后直接在 `chrome://extensions/` 点卡片右下角的 **刷新 ↻** 图标即可热更新！）
5. 回到 Discord 网页按 **`F5` 刷新页面** 即可生效。

## 如何配置 DeepSeek API

1. 点击浏览器右上角的「Discord 自由翻译」图标。
2. 切换到顶部 **`API 接口（DeepSeek 等）`** 标签页（默认即选中 **DeepSeek**）。
3. 粘贴你的 DeepSeek API Key（`sk-...`），模型默认 `deepseek-chat` 无需修改。
4. 点击 **`测试此 API 接口连通性`** 实测效果；确认无误后：
   - 想全部消息用 DeepSeek 自动翻译 → 点 **`保存并设为当前引擎`**；
   - 想平时 0 费用、只对个别黑话点精翻 → 点 **`仅保存(悬停精翻)`**。
