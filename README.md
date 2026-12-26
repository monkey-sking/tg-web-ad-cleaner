# Telegram Web 智能去广告（官方赞助 + 非官方软广防误杀）

同时支持 **Telegram Web A (`/a/`)** 与 **Telegram Web K (`/k/`)**，零外部依赖、零网络上报。

## 核心能力

1. **官方赞助广告彻底隐藏**：
   - Web A：`.SponsoredMessage`、左侧搜索赞助 `.search-result:has(.search-sponsored-badge)`
   - Web K：`.bubble.is-sponsored`、顶部固定赞助栏 `.pinned-sponsored`
2. **非官方硬广 / 软广智能折叠（防误杀）**：
   - **先剥离频道固定签名尾巴**：自动忽略 `合集 群组 恰饭 联系推广`、`频道名｜海外云服务器`、`合作&推广`、`商务合作` 等固定尾巴，避免正常帖子被误杀。
   - **高置信度一票命中**：显式 `#AD / #广告 / #推广 / #赞助 / #恰饭` 标签、广告展示区、菠菜/灰产、高频红包/返利短链（`shrtm.nu`、`u.jd.com` 等）、机场返佣。
   - **弱词多特征组合打分 + 正常内容降权保护**：VPN/机场/代充/邀请链接等需多特征同时命中才折叠；GitHub 开源分享、App Store 限免、正规安全新闻自动保护。
   - **折叠可一键展开**：命中的非官方广告和频道顶部广告置顶栏均折叠为一行极简灰条（标明命中原因），点一下即可展开查看。
   - **默认跳过私聊和我的收藏**：仅在频道与群组生效（私聊中转发带阅读数的频道消息也不会误触发）；右下角 `🛡️` 按钮随时可加自定义词（支持 `/正则/`）、白名单词、或将单个频道加白名单。

## 安装方式（任选其一）

### 方式 A：Chrome / Edge / Chromium 免油猴本地扩展
1. 打开浏览器的扩展管理页：`chrome://extensions`
2. 打开右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本目录下的 `extension/` 文件夹即可
4. 刷新 `https://web.telegram.org/`，右下角出现 `🛡️` 图标即生效

### 方式 B：油猴脚本（桌面 Tampermonkey / Violentmonkey，或 iPhone Safari）
- **桌面端一键安装**：安装 Tampermonkey / Violentmonkey 后，直接打开 [tg-web-ad-cleaner.user.js（Raw）](https://raw.githubusercontent.com/monkey-sking/tg-web-ad-cleaner/main/tg-web-ad-cleaner.user.js) 点击安装（支持后续自动检查更新）。
- **iPhone / iPad Safari**：在 App Store 安装免费开源扩展 **Userscripts**，将 `tg-web-ad-cleaner.user.js` 放进其脚本目录并启用，Safari 打开 `https://web.telegram.org/` 即可同时去官方与非官方广告。

## 本地开发与测试

```bash
# 修改 tg-web-ad-cleaner.user.js 后同步到扩展目录
npm run sync

# 校验 userscript 与 extension/content.js 完全一致并运行单元测试与回归套件
npm test
```

## License

MIT
