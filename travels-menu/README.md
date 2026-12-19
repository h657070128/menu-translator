# Travels 菜单识别双档网页版交付

日期：2026-12-09 18:33（北京时间，第二版）

目标：让 Yiling Cursor 在独立的 React 网页中复用 Travels 已发布版的识别提示词、模型请求、菜单解析、价格判断和点菜选项规则。

结论：ZIP 内含两套完整系统提示词、Build 41 对应的菜单规则源码、能本地启动的单图后端和浏览器接入模块。两档共开放三个模型，精细档可选 GPT-6 Astra 或 Qwen 4 Max。网页接入直接调用这些文件。两档都要做，快速档按菜直接加购，精细档支持选规格和口味。乌兹别克斯坦价格仍需增加并验证 UZS 规则。

## 1. 最快接入

1. 解压后运行 `npm ci`、`npm test`。测试使用虚构菜单，不请求模型、不产生费用。
2. 服务端配置自己的 `QWEN_API_KEY` 和 `OPENAI_API_KEY`，运行 `npm start`。缺哪个密钥，使用该档时返回 503。默认仅监听 `127.0.0.1:3000`。
3. React 开发服务器将 `/api/menu` 代理到后端。把 `web-client.mjs` 放进 React 项目，安装包内锁定版本的 `eventsource-parser`，调用 `readMenu({image, mode, model, signal, onUpdate})`。React 的 `onUpdate` 可以直接用 `setState`。
4. 启动时先选一档，结果和购物篮按识别请求隔离。切换后的同一张图如需重新识别，需要用户明确发起新的模型调用。后端每进程一次只准一个请求进入识别，忙时返回 429。
5. 若部署为远程服务，优先用同源登录网关保护付费接口，并按用户限额。独立服务非本机监听要求配置 `MENU_ACCESS_TOKEN`，这是自有访问凭证，可以由网关安全代加，勿写入 React 包。模型密钥始终在服务端。反向代理限制上传大小并关闭流缓冲。图片在请求期间处理，识别服务无历史结果或跨设备恢复接口。

## 2. 两档对照

| 项目 | 快速档 `fast` | 精细档 `detailed` |
| --- | --- | --- |
| 源预设 / 模型 | `qwen_flash_off` / 百炼 `qwen3.8-flash` | `astra_high` / OpenAI `gpt-6-astra` |
| 请求 | Chat Completions HTTP 流，`reasoning_effort: none`，快速档专用 JSON Schema，`max_tokens: 32768` | Responses HTTP 流，`reasoning.effort: high`，JSON object，`max_output_tokens: 32768`，`service_tier: default`，`store: false` |
| 图像 | JPEG Base64 data URL 放进用户消息的 `image_url.url` | 同样的 data URL 放到 `input_image.image_url`，`detail: original` |
| 输出 | 中文名、原文名、简介、翻译备注和价签。规格异价以文字展示，每菜一个加购目标 | 同样展示双语信息。可证实的规格与口味成为选项，按选中组合计价 |
| 用户操作 | 点加号直接加一份，减号减一份。规格价不同或未知时保留价签文字，数量可记、小计待确认 | 有可选项的菜点加号先打开规格/口味选择，匹配有效组合后加购；无选项的菜直接加购 |
| 源码入口 | `menu-quick-reading.js` → `menu-quick-heading-price.js` → 快速档派生规则 | `menu-astra-reading.js` → `menu-facts-output.js` → `menu-astra-ordering.js` |

独立网页固定以上两档，源应用同一份代码中还有其他模型预设。模型名与参数取自该版源码。自有账户是否能调用同名模型需要实测，网页不得在识别失败后悄悄替换模型。

### 用同一道菜看两档区别

假设菜单上印着「烤鱼，小份 £9 / 大份 £16；可选原味或辣味」，两档都显示菜名、原文、译文和这两档价格。

- 快速档把规格和口味放进说明。点加号就把「烤鱼」记为一份；因为没选大小，购物篮保留份数，金额显示待确认。如果该菜只有明确的固定价，则直接计入小计。适合先扫一遍、读懂菜单、快速记菜。
- 精细档把明确能选择的项目做成按钮。点加号先选大小和口味，选「大份 + 辣味」后按 £16 加一份，选「小份 + 原味」按 £9 加一份。原文含糊时保留说明和待确认状态。适合菜单有规格、同价口味、加价或价表，想边选边算的场景。

### 精细档另一个选项：Qwen 4 Max

| 项目 | Build 41 实际参数 |
| --- | --- |
| 预设 / 模型 | `qwen_max_low` / `qwen4-max` |
| 调用 | 阿里云百炼 Chat Completions HTTP，`stream: true`，`stream_options: {include_usage: true}` |
| 推理 | `reasoning_effort: "low"` |
| 输出 | `response_format: {type: "json_object"}`，`max_completion_tokens: 16384` |
| 图片 | JPEG Base64 data URL 放进用户消息的 `image_url.url` |
| 提示词与后端规则 | 逐字共用 Astra 的精细档系统提示词，图片指令单独提供。源码用 `menu-tier-output.js` 的 `AdvancedOutput` 接入精细识别和计价。 |
| 网页 | `mode=detailed&model=qwen_max`。和 Astra 共用规格、口味与组合价界面。密钥读取 `QWEN_API_KEY`。 |

`requests/fast.json`、`requests/detailed.json`、`requests/detailed-qwen-max.json` 由原版请求生成器直接导出。文件包含三个模型的完整请求字段、系统提示词、图片指令和 Flash JSON Schema，图片内容为空占位。模型选项改变时，由用户明确发起新识别，无自动换模型。快速档只接受 `flash`，精细档接受 `astra` 和 `qwen_max`，省略 `model` 时分别默认 Flash 和 Astra。

## 3. 后端执行顺序

1. `POST /api/menu/recognize?mode=fast|detailed&model=flash|astra|qwen_max`（按前述档位搭配），`multipart/form-data`，字段 `image`，仅一张。原图和规整后 JPEG 各限 8 MiB。适配层实解码 JPEG、PNG、WebP 单帧，限制输入像素，按方向转正，最长边 4096，输出 sRGB JPEG，编码质量 90，去掉文件元数据。iPhone 的原始图库选择和 HEIC 属于另一条客户端路径。
2. `server.js` 查档位并为当前图片和识别生成标识，计算 JPEG SHA-256。 `menu-rules.js` 选择对应完整提示词和规则版本。 `menu-provider.js` 直接组装实际请求并解析两个厂商的事件流。网页后端使用自己的供应商账户直接调用。原项目的地区转发与鉴权不属于此单图入口。
3. 百炼需正常 `finish_reason: stop` 和 `[DONE]` 才算完整。OpenAI 需 `response.output_text.done` 和 `response.completed`，且完成事件中的合并文本与收到的文本一致。拒绝、截断、连接中断和不符合结束条件都保留已确认的部分结果。
4. `MenuOutput` 按档位把完成的分组、菜品、规格转为字段明确的结果。它按印刷位置区分同名菜、独立处理字段，并支持后读到的证据修订已推送价格。 `menu-projection-v5.js` 核对变更顺序和摘要，应用撤回有争议金额、禁用失效组合等修订。服务端给浏览器发更新后的菜品条目。
5. 后端先返回 HTTP 上传与参数错误。成功进入流后由 `call.ended` 表示最终状态。上游 HTTP 200、已看到几个菜、连接自然结束分别是不同事实。取消或断线可结束本地接收，已发送的上游调用仍可能计费。
6. Node/Express 启动入口 `server.js`。依赖从 `package-lock.json` 安装，核心为 `busboy`、`sharp`、`@streamparser/json`、`ajv`、`eventsource-parser`。本交付应用上传超时 120 秒，供应商 HTTP 默认总预算 300 秒、空闲 90 秒。若放到函数计算，函数和网关端到端超时要覆盖上传、JPEG 解码和模型调用，代理须验证逐条推送。内存按目标图片上限和部署实例并发压测选定。

## 4. 价格与选项规则

- 模型先提供纸面证据。 `name`、`zh` 分别放原名和译文，`intro` 是独立的中文介绍。 `note`、`note_zh` 记录印刷说明。介绍里的常见做法不能充当这家店的确定配料。 `price_text` 保留整条价签，其中包含单位、税别、附加条件及货币。
- 计价由后端 `menu-printed-price.js` 和下游排序规则完成。后端需解释完整价签，识别固定单价、单位和币种。明确并列给出含税及未税价时，按原菜单明确的含税金额。未知数字、冲突、附加条件、范围价、按重量计价等只展示可信原文或待确认。
- 菜品或规格的明确例外优先。公共价只能传给证据适用的菜。若该菜有单独印刷但无法核定的价签，不偷偷继承公共价。远处脚注需纸面标记能唯一指向，歧义留待确认。
- 快速档的不同规格可以作为原文和译文说明。仅当各个有证据的规格价格、币种和税口径一致，才能归并为单一价格。规格异价、缺一档价格或有冲突时，直接加购只记菜和份数，数值仍未知。
- 精细档把可证实的 `choices`、`sizes`、价表 `rows[].cells[]` 转为 `ordering.option_groups`、`ordering.combinations`。同价口味仍可选，每个独立选项组选一项。按组合的 `option_ids` 完整匹配，使用该组合的 `original_price` 和 `price_status`。只采用 `available: true` 的有效组合。原文点单的备用项不当成一个已定价口味或规格。
- 后到证据可以修订已有行。以 `dish_id` 和 `combination_id` 记购物篮。若后续移除或禁用已选组合，保留已选记录供用户改选或减量，禁止继续加购，争议价格退出确定小计。每道菜合计最多 99 份。使用十进制定点计算，按币种分别计小计，缺价不按 0 元。
- Build 41 的原样价格器对「45 000 soʻm」会保留原文且自动金额为空。本仓的离线测试固定了这一事实。乌兹别克斯坦上线前，在独立网页分支增加 `UZS`、`soʻm` 和菜单实见拼法的明确识别，支持正常空格、不换行空格等分组。测试至少覆盖 45 000 soʻm → UZS 45000、45 000–60 000 soʻm → 保留区间、每公斤计价 → 保留单位和条件、无币种证据 → 不从地点推断币种。这个延伸尚未改入所附规则。原发布版的特殊统一价表达也有待修复案例，不能把原样复用当作已解决。

## 5. React 绑定与保存边界

- `web-client.mjs` 返回 `menu_title`、`currency_evidence`、`groups`、`items`、`evidence`、`issues`。分组以 `group_id` 关联，保持 `order_key` 顺序。菜卡主标题用 `chinese_name`，缺译时回退 `original_name`，原文与译文可同时看。简介 `explanation` 与印刷备注 `display_note` 分开展示。价格待确认时展示 `raw_text`。
- 快速档用 `ordering.presentation.default_combination_id` 和该目标的有效状态承接加减。精细档从 `option_groups` 渲染选择控件，报价看 `presentation.price_rows`，加购仍按可用组合的实际 ID。数量或价格有争议时，让用户看见哪个组合有问题。新请求使用独立购物篮，旧请求的异步回调通过 AbortController 与当前请求隔离。
- 网页流使用 `fetch` POST 和 UTF-8 增量解析。协议为 `event: call.started`、`event: menu.patch`、`event: call.ended`，每帧带数字 `id:` 和 JSON `data:`。补丁按修订号顺序合并，同菜 ID 更新原行。结束状态为 `complete`（完整且有菜）、`empty`（完整无菜）、`partial`（有可用行但未完整）、`failed`（没有可用行且未完整）。无终态断线时不能显示完整。该协议是所附网页适配层的协议。已发布 Travels 直接使用 `menu-stream-v5` 的 `projection.patch`，超大补丁会拆成 `projection.part`/ `projection.commit`，另有 `image.completed` 与 `call.ended`。前文举的 `item.complete` 不是这一版 v5 的主要菜品事件。
- 快速和精细两档都可以先做单图。当前已发布项目有连拍多图，按图片独立识别、最多两路上游调用重叠，并带会话恢复。网页第一版的单图识别仍复用本次冻结的同一套每图规则。展示或购物篮可在浏览器会话内保留，无需 MySQL / OSS。后续要跨设备恢复，再设计任务、事件回执和私有短期图片存储。原项目用于笔记保存、并发占位和断线恢复的 SQL 路径与本网页服务无关。源码中尽管保留了一些被共同模块引用的合同和历史规则，网页入口不会执行数据库代码。

## 6. 验收清单

交付时已通过 3 项离线检查，覆盖双档请求提示词逐字核对、原版 UZS 边界，以及三种模型选择的实际 HTTP 上传与 SSE（供应商响应均由测试模拟）。浏览器接线模块通过语法检查，React 页面、真实模型及云端部署待接收方验证。此交付的原规则来自已发布 1.7.13（Build 41）合并源码。

1. 离线运行 `npm test`。三个模型实际生成的完整请求须与所附 JSON 一致，HTTP 测试须证明相同菜单的快速档只有直接加购目标，精细档能选规格和口味并得到正确价格。
2. React 正常走各自的加购入口，支持完整、空、部分、失败及用户取消，后到补丁更新原菜。以虚构菜单验证原文优先、缺译、同名异价、同价口味、非价格数字和失效组合。
3. 用自己的账户完成所启用三个模型的小样实测，再验证真实乌兹别克斯坦菜单的 UZS 扩展、模型权限、首条结果是否实时到达以及费用。只有完成这些验证，才把网页标为可旅行使用。

## 7. 给 Yiling Cursor 可直接复制的接续提示词

> 读取本交付的 README 和 prompts 目录。把 ZIP 的 Node 服务运行起来，先执行 npm ci 和 npm test。React 通过同源反向代理接入 POST /api/menu/recognize，复用 web-client.mjs 和服务端 src/services 下的原规则源码。用 fast / detailed 两档，并在 detailed 提供 astra / qwen_max 选择。输入与状态、选项及购物篮行为严格按 README §2、§4、§5 实现。快速档直接加购和精细档选择有效组合都必须验收。价格以服务端证据判定，缺价不计入确定小计。以独立改动增加并测试 §4 的 UZS 支持，保留原价签。只用自己的服务端密钥配置，测试先用虚构菜单；需要真实付费验证时用自己的部署与账户。不接入 Travels 的账号、项目数据库、存储或线上接口。交付时逐项列离线测试结果和真实模型/网页验证结果，把未做项明确列出。

## 附录 A：快速档完整系统提示词

下文完整文本对应 `prompts/fast.system.txt`。单独发送给模型的图片指令为 `prompts/fast.image.txt`，同步附完整的 `fast.response-format.json`。


```text
Read the menu in its printed order for a Chinese-speaking traveller. Return one JSON object with title, currency if evident, and groups of dishes. Follow the rows, columns and panels. Each independently printed listing is one dish, even when the name repeats. Keep its notes on that occurrence. A group heading covers its listings.

Transcribe each group and dish name as printed in name. Translate the name alone into Simplified Chinese in zh, using the section and cuisine for context. Preserve unfamiliar spellings in name; use null for zh if you cannot translate reliably.

For each dish, write intro as one short Simplified Chinese sentence that helps a traveller decide what to order. Add a useful detail beyond the name, such as its main ingredient, cut, usual preparation or texture. Use the menu or reliable culinary knowledge; describe typical features as typical. Judge intro independently of zh. Use null for intro only when the dish is unidentifiable or no useful detail can be stated reliably.

Keep only the name in name and zh. Put remarks about preparation, serving conditions and same-price alternatives in note and note_zh, even when printed beside the name. Record a shared note once on its group. Treat a remark as a choice only when the menu offers alternatives within the same listing.

Copy a single printed price expression in full into price_text, including its unit, tax wording and conditions. Put a shared price on the group and individual exceptions on their dish. If the price depends on a size or choice, list the printed alternatives in sizes with text, zh and their printed price_text, preserving any table labels. Keep those priced alternatives together there. Leave the amounts as printed. Keep a distant footnote with its printed target.
```

## 附录 B：精细档完整系统提示词

完整文本与 `prompts/detailed.system.txt` 相同。图片指令见 `prompts/detailed.image.txt`。

```text
Read the menu in printed order, following its columns and panels. Return one JSON object with groups, each containing a dishes array. Include title:{text,zh} and currency when visible. Keep independently listed dishes separate, even when names repeat. Record shared facts once on their group and exceptions on the dish or size they concern. Omit unreadable facts.

Use name for the printed heading or dish name alone and zh for its Simplified Chinese translation. Preserve the original spelling. Use the section and cuisine to interpret unfamiliar terms. If the translation is uncertain, keep the original and omit zh. Put descriptive asides and service conditions in note and note_zh, even when printed beside a name. A unit or price alone is not a dish.

Use choices for alternatives the diner can select, including equally priced ones. Record shared choices once at group level. Each independent choice is a list of options with printed text and translation as {text,zh}. If a heading is printed, {choice,alternatives} can preserve it. Keep compound labels and printed surcharges intact. Fixed ingredients, a serving description and alternatives of unclear scope belong in notes.

Copy each full price label into price_text, including units, currency, tax wording and conditions. A panel-wide price belongs to the group even when printed beside the first dish. Use sizes [{text,zh,price_text}] for variants with their own printed prices; do not repeat them in choices. For tables use rows with printed text and cells with column and price_text. For a distant term use footer with its printed anchor in targets (mark, name, group or at).

For each recognisable dish, write intro in brief Simplified Chinese. Give reliable information beyond the name that helps someone order. Distinguish typical features from this restaurant’s printed details. Omit intro if no useful detail is reliable.
```

## 附录 C：Qwen Max 精细档的图片指令

系统提示词与附录 B 逐字相同，包内有独立副本。图片指令如下。

```text
Return JSON with title:{text,zh}, currency, and groups containing a dishes array.
```
