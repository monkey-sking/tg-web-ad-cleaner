import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  DEFAULT_CONFIG,
  stripChannelFooter,
  classifyMessage,
  extractReadableText,
  detectIsChannelOrGroup,
} = require("../tg-web-ad-cleaner.user.js");

// =========================================================================
// 1. Tier 1 Hard Rules (Explicit tags, ad zones, gambling, rebates, affiliate)
// =========================================================================

const hardAdCases = [
  {
    name: "Explicit #AD hashtag",
    text: "全新客户端上线体验 #AD\n支持多端同步",
    links: [],
  },
  {
    name: "Explicit #推广 hashtag with channel footer",
    text: "限时优惠活动\n\n合集 群组 恰饭 联系推广\n\n#工具 #推广\n\n示例频道｜海外云服务器",
    links: [],
  },
  {
    name: "Pinned ad showcase banner",
    text: "广告展示区：商务投放请联系机器人",
    links: [],
  },
  {
    name: "Gambling / gray-industry promo",
    text: "实力平台 充提自由\n真人｜电子｜彩票｜体育 捕鱼起步返水",
    links: [],
  },
  {
    name: "Rebate shortlink & red packet promo",
    text: "放水，领今日消费红包\nhttps://shrtm.nu/example123",
    links: ["https://shrtm.nu/example123"],
  },
  {
    name: "E-commerce rebate shortlink",
    text: "日常好价，先领券再下单",
    links: ["https://u.jd.com/example123"],
  },
  {
    name: "Airport affiliate / 1-yuan proxy promo",
    text: "示例高速节点 1元100G\n真正的一元机场，晚高峰8K秒开\n循环返佣40%，诚招分站代理",
    links: [],
  },
];

for (const tc of hardAdCases) {
  const res = classifyMessage(tc.text, tc.links, DEFAULT_CONFIG);
  assert.equal(res.isAd, true, `Expected hard ad match for: ${tc.name}`);
}

// =========================================================================
// 2. Tier 2 Combo Scoring & Safe-Content Dampener
// =========================================================================

const comboAdCases = [
  {
    name: "Untagged VPN promo (VPN + marketing copy)",
    text: "还在为网络付费心疼？告别广告轰炸！\n真正永久免费VPN，极速加速器，无需看广告即可直连。",
    links: [],
  },
  {
    name: "Untagged airport panel promo (panel + marketing copy)",
    text: "定制你的专属品牌，一键搞定客户端与运维\n全面兼容 Xboard / V2Board / SSPanel\n五端全覆盖，支持低倍率线路",
    links: [],
  },
  {
    name: "Untagged software promo with CTA + promo link",
    text: "十二月软件特惠活动开启！强烈推荐购买，限时 6 折起",
    links: ["https://example.com/promotion/winter?utm_source=promo"],
  },
  {
    name: "Untagged AI / card cashback promo",
    text: "正规代充稳定续费，U 卡刷卡返现 20%，七大核心优势",
    links: ["https://example.com/register?code=DEMO"],
  },
  {
    name: "Pinned ad with combo signals",
    text: "Pinned message #3 全线升级｜加量不加价\n倍率 3x -> 1x，日常套餐价格，专线级体验\n低到离谱的价格，优惠购买点击进入",
    links: [],
  },
];

for (const tc of comboAdCases) {
  const res = classifyMessage(tc.text, tc.links, DEFAULT_CONFIG);
  assert.equal(res.isAd, true, `Expected combo ad match for: ${tc.name} (got score=${res.score})`);
}

const normalPostCases = [
  {
    name: "Open-source GitHub share with recurring promo footer",
    text: [
      "ExampleTool: 基于 Rust 的开源跨平台桌面监控工具",
      "• 支持 CPU、内存和磁盘状态查看",
      "https://github.com/example-org/example-tool",
      "",
      "合集 群组 恰饭 联系推广",
      "#开源 #工具",
      "示例频道｜海外云服务器",
    ].join("\n"),
    links: ["https://github.com/example-org/example-tool"],
  },
  {
    name: "App update changelog with business footer",
    text: [
      "示例工具更新 v2.4.0",
      "修复若干稳定性问题，感谢 issue 反馈",
      "承接频道/群广告",
      "合集 群组 恰饭推荐 联系推广",
      "示例频道｜海外云服务器",
    ].join("\n"),
    links: [],
  },
  {
    name: "Factual security news mentioning USDT / card",
    text: "某交易平台发布声明称已完成安全通知排查，已验证账户资产不受影响，USDT 提现已恢复正常。\n合作&推广：@example_bot",
    links: [],
  },
  {
    name: "App Store freebie share (#应用限免)",
    text: "今日 #应用限免 推荐：轻量级专注计时器，无内购。\nhttps://apps.apple.com/app/id000000000",
    links: ["https://apps.apple.com/app/id000000000"],
  },
  {
    name: "Normal pinned announcement",
    text: "Pinned message #1 频道规则与投稿说明，欢迎交流分享开源项目。",
    links: [],
  },
];

for (const tc of normalPostCases) {
  const res = classifyMessage(tc.text, tc.links, DEFAULT_CONFIG);
  assert.equal(
    res.isAd,
    false,
    `False positive on normal post: ${tc.name} (score=${res.score}, reasons=${res.reasons.join(",")})`
  );
}

// =========================================================================
// 3. Footer Stripping, Custom Keywords, Regex, and Whitelist Priority
// =========================================================================

const stripped = stripChannelFooter(
  "正常内容第一行\n合集 群组 恰饭 联系推广\n合作&推广：@example_bot\n示例频道｜海外云服务器\n正常内容第二行"
);
assert.equal(stripped, "正常内容第一行\n正常内容第二行");

const customCfg = {
  ...DEFAULT_CONFIG,
  customKeywords: ["某冷门品牌", "/抽奖.*周边/i"],
  whitelistKeywords: ["重要公告"],
};
assert.equal(classifyMessage("推荐一个某冷门品牌产品", [], customCfg).isAd, true);
assert.equal(classifyMessage("今天抽奖送限定周边", [], customCfg).isAd, true);
assert.equal(classifyMessage("重要公告 #AD 某冷门品牌", [], customCfg).isAd, false);

// =========================================================================
// 4. Regression Tests: Flicker Prevention & Layout-Independent DOM Extraction
// =========================================================================

function mkText(value) {
  return { nodeType: 3, nodeValue: value };
}
function mkEl(tagName, classes = [], childNodes = []) {
  const set = new Set(classes);
  return {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    classList: { contains: (c) => set.has(c) },
    childNodes,
  };
}

// Reproduces Web A message DOM (<br>, inline custom-emoji divs, MessageMeta, channel footer)
const mockWebAMsg = mkEl("div", ["text-content", "clearfix"], [
  mkEl("canvas", ["shared-canvas"], []),
  mkEl("strong", [], [
    mkText("示例高速机场 1元100G"),
    mkEl("br"),
    mkText("真正的一元机场，性价比机场"),
    mkEl("br"),
    mkEl("br"),
  ]),
  mkEl("div", ["custom-emoji", "emoji"], [mkEl("img")]),
  mkText("三网优化线路"),
  mkEl("br"),
  mkText("晚高峰8K视频秒开不卡顿"),
  mkEl("br"),
  mkEl("a", ["text-entity-link"], [mkText("合集")]),
  mkText("\u00A0"),
  mkEl("div", ["custom-emoji", "emoji"], [mkEl("img")]),
  mkText("\u00A0"),
  mkEl("a", ["text-entity-link"], [mkText("群组")]),
  mkText("\u00A0"),
  mkEl("a", ["text-entity-link"], [mkText("恰饭")]),
  mkText("\u00A0"),
  mkEl("a", ["text-entity-link"], [mkText("联系推广")]),
  mkEl("br"),
  mkEl("br"),
  mkEl("div", ["custom-emoji", "emoji"], [mkEl("img")]),
  mkEl("a", ["text-entity-link"], [mkText("#节点")]),
  mkText("\u00A0"),
  mkEl("a", ["text-entity-link"], [mkText("#推广")]),
  mkEl("br"),
  mkEl("a", ["text-entity-link"], [mkText("示例频道｜海外云服务器")]),
  mkEl("span", ["MessageMeta"], [mkText("2.3K"), mkText("13:01")]),
]);

const extractedMsg = extractReadableText(mockWebAMsg);
assert.ok(extractedMsg.includes("\n"), "extractReadableText must preserve <br> newlines regardless of CSS display");
assert.ok(!extractedMsg.includes("2.3K"), "extractReadableText must skip .MessageMeta");
assert.equal(classifyMessage(extractedMsg, [], DEFAULT_CONFIG).isAd, true);

// Inline custom-emoji separating text and #AD must not glue tokens together
const mockEmojiBeforeTag = mkEl("div", ["text-content"], [
  mkText("推广文案"),
  mkEl("div", ["custom-emoji", "emoji"], [mkEl("img")]),
  mkEl("a", [], [mkText("#AD")]),
]);
assert.equal(classifyMessage(extractReadableText(mockEmojiBeforeTag), [], DEFAULT_CONFIG).isAd, true);

// Pinned wrapper: skip our own .tgac-pinned-bar, <svg>, and inactive Transition_slide
const mockPinned = mkEl("div", ["HeaderPinnedMessageWrapper"], [
  mkEl("div", ["tgac-pinned-bar"], [mkText("置顶广告 · 机场/节点营销")]),
  mkEl("svg", [], [mkText("svg noise")]),
  mkEl("div", ["Transition_slide"], [mkText("旧置顶内容 #AD")]),
  mkEl("div", ["Transition_slide", "Transition_slide-active"], [
    mkEl("p", [], [mkText("Pinned message #1 正常公告通知")]),
  ]),
]);
const extractedPinned = extractReadableText(mockPinned);
assert.equal(extractedPinned, "Pinned message #1 正常公告通知");
assert.equal(classifyMessage(extractedPinned, [], DEFAULT_CONFIG).isAd, false);

// Defense in depth: single-line flattened ad (>50 chars) containing a channel footer must not be wiped out
const flattenedAd =
  "示例高速机场 1元100G 真正的一元机场，性价比机场，三网优化晚高峰8K视频秒开不卡顿循环返佣40% 合集 群组 恰饭 联系推广 示例频道｜海外云服务器";
assert.equal(classifyMessage(flattenedAd, [], DEFAULT_CONFIG).isAd, true);

// =========================================================================
// 5. DM / Saved Messages Protection (Forwarded Channel Posts Must Not Trigger)
// =========================================================================

assert.equal(detectIsChannelOrGroup("#-1001234567890", "", false), true);
assert.equal(detectIsChannelOrGroup("#123456789", "", true), false, "Positive numeric Web A DM must stay false even with forwarded .has-views");
assert.equal(detectIsChannelOrGroup("", "123456789", true), false, "Positive numeric Web K DM must stay false even with forwarded .views");
assert.equal(detectIsChannelOrGroup("", "-1001234567890", false), true);
assert.equal(detectIsChannelOrGroup("#@example_channel", "", true), true);

console.log("ALL UNIT & REGRESSION ASSERTIONS PASSED!");
