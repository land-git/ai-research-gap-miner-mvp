# 测试报告 — mvp-v0.1

> 角色：Test（独立 Agent，与 Dev 独立）｜测试时间：2026-11-29 16:01–16:09（北京时间）｜被测版本：mvp-v0.1
>
> 依据：`06-开发计划.md` §5（PIPE-1~8）、`04-PRD.md` §2/§5/§11/§14（US3/US6/US7/US8/US9/US10/US11/US19/US20/US21）、`CLAUDE.md` §3 三权分立
>
> 环境：Windows 10 19045｜Node v24.21.0｜服务以 127.0.0.1 独立端口启动，测试结束已全部关闭（3100~3106 无监听进程）
>
> 约束遵守：未修改任何实现代码、`.env`/`.env.txt` 或验收标准；Key 全程未回显；真实 DeepSeek 调用共 **15 次**（上限 15），未超支

## 1. 执行方式与成本

测试脚本位于 `D:\claude code\论文写作\tests\harness\`，只调用被测服务 HTTP 接口或只读数据文件；服务由脚本以子进程方式启动/停止。主要命令：

```bash
cd "D:/claude code/论文写作/mvp"
node "D:/claude code/论文写作/tests/harness/run-tests.mjs"          # T-01~T-14 主套件
node "D:/claude code/论文写作/tests/harness/run-happy.mjs"          # T-04/05/07/12 干净批次补测（4 篇）
node "D:/claude code/论文写作/tests/harness/retest-boundary.mjs"    # T-02/T-03 零 API 复核
node "D:/claude code/论文写作/tests/harness/scan-corpus.mjs"        # PIPE-1 全语料解析质量扫描（零 API）
```

环境变量注入（未改文件）：主服务 `PORT=3100 MAX_DOC_CHARS=3000`；预算服务 `PORT=3101 TASK_CHAR_BUDGET=1000 MAX_DOC_CHARS=3000`；故障服务 `PORT=3102 DEEPSEEK_API_KEY=invalid-test-key MAX_DOC_CHARS=3000`；干净批次 `PORT=3104 MAX_DOC_CHARS=3000`；边界复核 `PORT=3106 MAX_DOC_CHARS=3000`。

真实 API 调用明细（合计 15 次）：

| 任务 | 调用次数 | 构成 |
| --- | --- | --- |
| 3 篇主批次（t_cfa9c56a…，gapless） | 6 | 证据抽取 3 + 缺口 1 + 追问 2 |
| 预算护栏批次（已删除） | 1 | 首次证据抽取即熔断 |
| 单篇 gapless 直调 | 2 | 证据抽取 1 + 缺口 1 |
| 4 篇干净批次（t_f6010f7f…，ready） | 6 | 证据抽取 4 + 缺口 1 + 选题 1 |
| invalid Key 故障批次 | 1（401，非真实 Key 额度） | 首次证据抽取即鉴权失败 |

## 2. 用例与结果

| 用例 | 命令 / 方式 | 实际输出摘要（关键行） | 结果 |
| --- | --- | --- | --- |
| T-01 启动与健康检查 | `run-tests.mjs` T-01：GET `/api/health` + 读取启动日志 | HTTP 200；`ok=true`；`apiKeyLoaded=true`；`apiKeySource=.env`；health/启动日志均未出现 Key 值或 `sk-…`；启动日志正常 | **PASS** |
| T-02 上传预检 | `retest-boundary.mjs`：POST `/api/uploads`，8 个文件（3 正常 + 5 边界），轮询 GET `/api/uploads/:id` | `done=true`，通过 3、失败 5；非 PDF、损坏、扫描件、加密、>50MB 均返回中文原因+白话建议（明细见 §2.1） | **PASS**（附观察 O-1） |
| T-03 中文解析 | `retest-boundary.mjs` T03；`scan-corpus.mjs` | B2：15 页/24408 字符/中文 13217；N02：23 页/29549/中文 13649；**N01：11 页/16022/中文 0（乱码）**；全语料 58 篇：50 返回 ok（含 N01 乱码）、8 扫描件明确拒绝；49 篇文本可用 | **FAIL**（见 §3） |
| T-04 证据锚点 | `run-tests.mjs` T-04（3 篇批）；`run-happy.mjs` T04H（4 篇批） | 3 篇批：7 条证据（B2 4、N02 3），7 条证据 + 61 个关联锚点全量校验，定位失败 0、无锚点结论 0；4 篇批：14 条证据，全部关联锚点可回原文，无锚点结论 0 | **PASS** |
| T-05 缺口矩阵 | `run-tests.mjs` T-05；`run-happy.mjs` T05H | 3 篇批：5 子主题×4 维，20 单元格均有 `evidence_count`/`support`/`refute`/`confidence`，可靠缺口 0 → gapless（与模式规则一致）；4 篇批：5×4 维，可靠缺口 8，选题 5 | **PASS**（附观察 O-2） |
| T-06 证据不足模式 | `run-tests.mjs` T-06：服务端强制≥3 篇，故直接调用 `runPipeline` 构造单篇任务 | 状态 `gapless`；证据 4 条；可靠缺口 0；选题 0；扩充建议 4 条；`report.mode=gapless`；`missingSections=[候选选题,写作建议]`；2 次调用 | **PASS** |
| T-07 选题 | `run-happy.mjs` T07H（4 篇干净同主题文献） | 5 个选题；四维评分均为 1~5 整数且总分=分项和；每选题锚点非空且全部可回原文；写作建议 abstract/intro/review/question 四节齐全 | **PASS** |
| T-08 追问 | `run-tests.mjs` T-08：POST `/api/tasks/:id/followups` ×11 + GET | 首个「生成式 AI 对就业和薪资」问题被模型按证据拒答；换「这批文献关于就业的主要发现是什么？」返回 4 个锚点；作者问题拒答并给建议；无关问题「火星天气」拒答；第 10 轮后第 11 轮 HTTP 400「追问已达 10 轮上限」；消息共 20 条 | **PASS** |
| T-09 导出 | `run-tests.mjs` T-09：GET `/api/tasks/:id/export`；另用 `buildMarkdown` 核对 ready 报告 | HTTP 200；`text/markdown; charset=utf-8`；`filename*` 解码为「研究缺口分析报告_t_cfa9c56a-f.md」；含文献证据、低置信度清单（12 条）、审计区、写作建议、缺口矩阵；40 处 `p.N` 引文；ready 报告导出含 5 个选题、4 节写作建议、94 处引文、14 条原句、16825 字符；无 Key 泄露 | **PASS** |
| T-10 成本护栏 | `run-tests.mjs` T-10：`TASK_CHAR_BUDGET=1000` 独立服务 | 状态 `partial`；`usage.chars=4658/1000`；`exceeded=true`；报告 note 含预算上限与「已交付已生成部分」；导出含「注意：…预算」；`missingSections=[缺口矩阵,候选选题,写作建议]`；1 次调用即熔断 | **PASS** |
| T-11 任务删除 | `run-tests.mjs` T-11：DELETE 预算批任务后复查 | DELETE HTTP 200「任务已删除，报告与上传原文已一并删除」；GET 任务/报告/导出均 404；任务 JSON、报告 JSON、uploads 原文目录全部删除（删除前 9 项）；列表不再出现 | **PASS** |
| T-12 进度轮询 | `run-happy.mjs` T12H（4 篇干净批）；`run-tests.mjs` T-12（3 篇批） | 4 篇批：`draft→parsing→extracting→gapping→topics→ready`，进度 `0,3,10,24,37,51,68,86,100` 单调，stages 四阶段齐全，24.3s；3 篇批：`draft→parsing→extracting→gapping→gapless`，进度 `0,3,10,68,100` 单调，属 gapless 正常分支 | **PASS** |
| T-13 错误白话 | `run-tests.mjs` T-13：缺 uploadId、无效 uploadId、坏 JSON、1.2MB 字段、重复提交、无文件、61 文件、501 字追问、API 404 | HTTP 400/404/400/413/409/400/400/400/404；全部返回中文可读错误（如「缺少 uploadId，请先上传文献。」「请求内容过大，请刷新页面后重试。」「追问已达 10 轮上限…」） | **PASS** |
| T-14 API 故障路径 | `run-tests.mjs` T-14：`DEEPSEEK_API_KEY=invalid-test-key` 独立服务 | 任务状态 `failed`；错误「DeepSeek API 鉴权失败：请检查 mvp/.env 或 .env.txt 中的 DEEPSEEK_API_KEY 是否正确、账户是否可用。」；GET 报告 HTTP 409 并带中文失败说明；启动日志未回显 Key | **PASS** |

### 2.1 T-02 逐文件预检结果

| 文件 | 状态 | 中文原因 | 白话建议 |
| --- | --- | --- | --- |
| B2_廖婉晴等_大语言模型对劳动力需求的影响.pdf | ok | —（15 页/24408 字符） | — |
| N01_机器人和人工智能对就业的影响及趋势_2019.pdf | ok（**但文本乱码，见 T-03**） | —（11 页/16022 字符） | — |
| N02_人工智能发展对中国制造业就业的影响_2023.pdf | ok | —（23 页/29549 字符） | — |
| fake_text.pdf（文本改名 .pdf） | failed | 文件内容不是有效的 PDF（可能只是把扩展名改成了 .pdf） | 请提供原始 PDF 文件，或先用办公软件「导出为 PDF」 |
| corrupt.pdf（截断字节） | failed | PDF 解析失败：文件可能损坏或格式不规范 | 请先用 Adobe Reader/Edge 打开确认能正常显示，再「另存为 PDF」后上传 |
| scanned_no_text.pdf（无文本层） | failed | 扫描件：首版不支持 OCR，请提供文字版 PDF | 请用可复制文字的 PDF；若是扫描件，请先用 OCR 工具转成文字版后再上传 |
| encrypted.pdf（加密字典） | failed | 文件已加密/密码保护，无法读取 | 请解除密码保护（用阅读器另存为无密码 PDF）后重新上传 |
| big_51mb.pdf（51MB 稀疏文件） | failed | 文件超过 50MB 上限（51.0MB） | 请压缩 PDF 或拆分后重新上传 |

### 2.2 T-03 抽样解析结果

| 文件 | 页数 | 字符数 | 中文字符 | 首段样本 | 结论 |
| --- | --- | --- | --- | --- | --- |
| B2_廖婉晴等_大语言模型对劳动力需求的影响.pdf | 15 | 24408 | 13217 | 「大语言模型对劳动力需求的影响 − 基于上市公司招聘数据的研究…」 | 正常 |
| N01_机器人和人工智能对就业的影响及趋势_2019.pdf | 11 | 16022 | **0** | 「`TaTFbcdef*NOLgh ÆÓ! !"#$!'t$ …」 | **乱码** |
| N02_人工智能发展对中国制造业就业的影响_2023.pdf | 23 | 29549 | 13649 | 「人工智能发展对中国制造业就业的影响…」 | 正常 |

PIPE-1 全语料扫描（58 篇）：50 篇返回 ok（其中 1 篇为 N01 乱码）、8 篇扫描件被正确拒绝并提示 OCR，即 49 篇文本可用；中文文献 47 篇中 38 篇正常、1 篇乱码、8 篇扫描件；英文文献 11 篇全部正常。

### 2.3 T-04 锚点抽检（4 篇干净批，节选 10 条）

| 锚点 | 文献/页码 | 原句节选 | 回原文定位 |
| --- | --- | --- | --- |
| E1 | N02 p.1 | 「研究结果表明, 2011 - 2019 年各省人工智能发展水平逐年提升且呈现 “东高西低”」 | 是 |
| E2 | N02 p.1 | 「非线性模型检验显示, 人工智能发展对制造业就业规模和低技能就业的影响呈 “正 U 型”」 | 是 |
| E3 | N02 p.1 | 「由空间杜宾模型进一步检验可知, 人工智能发展对制造业就业规模…产生显著的正向空间溢出效应」 | 是 |
| E4 | B3 p.1 | 「研究发现，人工智能技术显著扩大了制造业企业的整体就业规模…」 | 是 |
| E5 | B3 p.1 | 「进一步分析，人工智能技术的应用对研究生学历和高中及以下学历的员工有显著的正向效应…」 | 是 |
| E6 | B3 p.1 | 「而且，人工智能技术对制造业就业规模的影响在不同部门、不同细分行业和不同地区中表现各异。」 | 是 |
| E7 | N34 p.1 | 「基准回归和稳健性检验的估计结果表明，国内机器人产生的补偿效应要大于替代效应…」 | 是 |
| E8 | N34 p.1 | 「而国外机器人经中间品贸易渠道会对制造业就业产生补偿效应…」 | 是 |
| E9 | N34 p.1 | 「此外，异质性分析发现，国内外工业机器人应用对就业的影响存在个体异质性、行业异质性以及区域异质性…」 | 是 |
| E10 | N34 p.1 | 「进一步研究得出，国外机器人应用主要是通过改变地区的出口贸易结构而影响劳动力就业。」 | 是 |

校验口径：页码须在 `1..numPages`；引文按空白/标点归一化后须能在该页原文中定位；覆盖 evidence、gaps、topics、lowConfidence、矩阵单元格全部锚点。3 篇批 61 个关联锚点、4 篇批全部关联锚点均 0 失败，**无锚点结论数=0**。

### 2.4 T-07 选题（4 篇干净批）

5 个选题，四维评分依次为 `[3,3,3,4]`、`[3,4,3,4]`、`[2,3,2,5]`、`[3,3,3,4]`、`[4,4,4,3]`，总分分别为 13/14/12/13/15；每个选题锚点均非空且可回原文；写作建议四节齐全。选题题名示例：「人工智能与工业机器人对制造业就业总量的非线性与空间溢出效应…」「人工智能技术应用与制造业技能结构极化…」「工业机器人应用、任务构成与城市就业结构转型…」。

## 3. 失败详情：T-03 中文解析（PIPE-1）

**事实**

- `N01_机器人和人工智能对就业的影响及趋势_2019.pdf` 被预检标记为 `ok`（11 页、16022 字符、avgChars 远高于 50），但解析文本**中文 0 字符**，为不可读乱码：`` `TaTFbcdef*NOLgh ÆÓ! !"#$!'t$ ¤ÐÙE+ó)μÀÁno%caÊ(Lum_ãv)J… ``
- 该文件进入证据抽取后得到 **0 条 finding**；3 篇主批次因此只有 B2、N02 两篇产出证据（7 条）。
- 缺口模型把 5 个子主题分别归到单篇文献下（每行仅 B2 或仅 N02），按实现的行级「可靠缺口=行内≥2 篇文献」规则，`reliableGapCount=0`，任务进入 `gapless`，未生成候选选题。
- 全语料扫描确认：这是 47 篇中文文献中的**孤例**；8 篇扫描件被正确拒绝，38 篇中文正常，英文 11 篇正常。问题真实存在且可复现，不是抽样偶然。

**违反的验收口径**

- PIPE-1：「上传 ≤60 篇 PDF（中英文、有文本层）可解析；扫描件/加密件有明确失败提示」。N01 有文本对象但解析结果不可用，预检未给出任何失败提示，违反「可解析」与「明确失败提示」二选一的要求。
- T-03：「解析文本非空且含中文」——N01 文本非空但中文为 0。
- US11：「上传失败时想知道为什么和怎么办」——当前用户会以为 N01 成功，后续得到 gapless，无法定位是该文件解析问题。

**期望行为（验收口径，不指定实现方式）**

- N01 这类 PDF 要么正确提取出可用的中文文本；要么在预检阶段被识别为「文本层不可用/编码不受支持」，逐文件返回中文原因与白话建议（如「无法提取中文文字，请提供文字版或 OCR 版」），不得以乱码文本标记 `ok` 并送入证据抽取。

**影响面**

- 直接失败：T-03、PIPE-1。
- 连带影响：3 篇主批次无法走到 topics/ready（T-07/T-12 在该批次不可评估）；已用 4 篇干净同主题文献补测，ready/topics 路径正常。
- 不代表 ready 路径整体不可用：4 篇干净批次 5 个选题、8 个可靠缺口、14 条证据全部通过。

## 4. 观察项（不计入失败，供 Dev/Accept 判断）

- **O-1（T-02）**：解析级失败的原文件（corrupt/scanned/encrypted 共 3 个）在预检后仍保留于 `mvp/data/uploads/<id>/source/`，任务删除时随 `uploads` 目录一并清理（T-11 已验证清理）。PRD §7 允许会话期保留原文，验收口径未要求预检阶段立即删除，故 T-02 记 PASS；若从最小化留存角度，可考虑失败即删。
- **O-2（T-05）**：4 篇批 8 个「可靠缺口」中，2 个（就业技能结构×情境、空间溢出×知识）的锚点仅来自 1 篇文献；其余 6 个有 ≥2 篇。实现按「子主题行内 ≥2 篇文献」判定可靠；若按 PRD §2「可靠缺口=≥2 条独立文献锚点」严格解读，这 2 个的缺口级锚点不足。即便剔除这 2 个，仍有 6 个可靠缺口（≥2），选题生成不受影响；请 Accept 按 PRD 术语表判定是否需要收紧。
- **O-3（T-08）**：首个正常问题（生成式 AI 对就业与薪资）被模型按证据拒答，换问「这批文献关于就业的主要发现」后返回 4 个锚点。拒答本身符合「无证据明确拒答」，但也说明问题措辞会影响检索命中；不计失败。
- **O-4（T-12）**：3 篇主批次的终点是 `gapless` 而非 `ready`，状态机行为与证据不足模式一致；完整六状态推进已在 4 篇干净批次验证。若产品要求「任意通过预检的 3 篇批次都必须 ready」，则需另行定义；当前验收口径 T-05 明确「可靠缺口<2 → 证据不足模式」。
- **O-5（T-09）**：前端下载文件名通过静态核对 `mvp/public/index.html` 第 913–919 行（`a.download = base + ".md"`，base 由报告标题去除非法字符生成）与服务器 `Content-Disposition` 双重验证；未做真实浏览器点击下载（无浏览器自动化依赖）。报告标题含时间冒号时，前端会替换为下划线，属预期清洗。
- **O-6（T-08 计轮）**：拒答轮次也计入 10 轮上限（本次第 3~10 轮为拒答），符合 PRD「每任务 ≤10 轮」的字面口径。

## 5. PIPE-1~8 对照

| 口径 | 覆盖用例 | 结果 | 证据摘要 |
| --- | --- | --- | --- |
| PIPE-1 上传与解析 | T-02、T-03、全语料扫描 | **FAIL** | 边界 5 类提示全部正确；但 N01 文本层乱码仍判 ok（中文 0/16022 字符），违反「有文本层可解析/明确失败提示」 |
| PIPE-2 页码锚点 | T-04 | PASS | 3 篇批 7 条证据 + 61 个关联锚点、4 篇批全部锚点均可在标注页原文定位；0 失败 |
| PIPE-3 四维矩阵与证据不足 | T-05、T-06 | PASS | 20 单元格均含证据数与置信度；3 篇批可靠 0 → gapless；单篇直调 gapless、无选题、4 条扩充建议 |
| PIPE-4 3~5 选题+评分+写作建议 | T-07 | PASS | 4 篇批 5 选题、四维 1~5、锚点可回原文、写作建议四节 |
| PIPE-5 追问锚点/拒答/10 轮 | T-08 | PASS | 正常问答 4 锚点；作者/无关问题拒答+建议；第 11 轮 400 |
| PIPE-6 导出含引文/低置信度 | T-09 | PASS | 40 处引文、12 条低置信度、审计区；ready 报告 94 处引文、5 选题 |
| PIPE-7 成本护栏 | T-10 | PASS | 1000 字符预算下 4658 字符即熔断 partial，报告/导出带提示 |
| PIPE-8 无锚点结论=0 | T-04 | PASS | evidence/gaps/topics/lowConfidence/cells 全量校验 0 无锚点；摘要为归纳性文字，schema 不要求逐条锚点，未计入 |

## 复测记录（mvp-v0.2）

> 角色：Test（独立 Agent，与 Dev 独立）｜复测时间：2026-11-29 16:19–16:27（北京时间）｜被测版本：mvp-v0.2（`mvp/package.json` 0.2.0；`pipeline.js` 新增 `assessTextReadability()/isUnreadableTextLayer()`）
>
> 范围：T-03 修复验证（零 API）＋ 3 篇干净批主回归（真实 API）＋ 关键用例回归（T-01/T-08/T-10/T-13）。未修改实现代码、验收标准、CHANGELOG、`.env`/`.env.txt`；Key 全程未回显。测试资产变更仅限 `tests/harness/`。
>
> 环境：Windows 10 19045｜Node v24.21.0｜服务以 3106/3130/3131 独立端口启动；复测结束已全部关闭（31xx 无监听、无 node 进程）。

### 复测用例与结果

| 用例 | 命令 / 方式 | 实际输出摘要（关键行） | 结果 |
| --- | --- | --- | --- |
| T-03A 预检边界（零 API） | `node tests/harness/retest-boundary.mjs`（port 3106） | 10 文件：B2/N02/W01/W07 为 ok；**N01 为 failed**，原因「文本层编码异常：无法提取可读的中文或英文文字（文档内嵌字体编码可能不受支持）」，建议「请提供文字版 PDF；若 PDF 无法复制文字，请先用 OCR 工具转成文字版后再上传」；fake/corrupt/scanned/encrypted/51MB 仍 failed；passed=4/failed=6 | **PASS** |
| T-03B 全语料复扫（零 API） | `node tests/harness/scan-corpus.mjs` | 58 篇：**49 ok / 9 failed，乱码 0**；中文 47 篇中 38 ok、9 failed（8 扫描件＋N01），英文 11/11 ok；与 v0.1 基线逐篇对比：**仅 N01 `ok→failed`**，无 failed→ok、无 ok→乱码回归 | **PASS** |
| 主批次 A（建议组合） | `retest-v02-main.mjs`：port 3130、`MAX_DOC_CHARS=3000`、N02+B2+N34 | 预检 3/3；任务 `t_77086c34…` 终点 **`gapless`**（100%、4 次调用、9.1s）；状态 parsing→extracting→gapping→gapless，进度 3,10,28,46,68,100 单调；4 子主题×4 维、16 单元格、可靠缺口 **1** → 按 PIPE-3 进入证据不足模式；T-04 10 条证据/43 个关联锚点 0 失败、无锚点结论 0；T-09 导出 30 处引文、低置信度 10 条 | **观察 O-R1**（非 N01 降级；PIPE-3 合规分支，未达任务书「ready」预期） |
| 主批次 B（ready 路径） | `retest-v02-ready.mjs`：port 3130、`MAX_DOC_CHARS=3000`、N02+B3+N34 | 任务 `t_a4817699…` 终点 **`ready`**（5 次调用、16.9s）；状态 parsing→extracting→gapping→topics→ready，进度 3,10,28,46,68,86,100 单调；5 子主题×4 维、20 单元格、**可靠缺口 4**；选题 4 个、四维评分 `[3/4/3/4][4/4/4/4][3/4/3/4][3/4/3/4]`、总分 14/16/14/14、锚点 3/4/4/4 全可回原文、写作建议四节齐全 | **PASS** |
| T-04 证据锚点 | 主批次 A/B 全量校验 | A：10 条证据＋43 个关联锚点；B：9 条证据＋71 个关联锚点。证据/gaps/topics/lowConfidence/矩阵单元格全部锚点逐条回原文定位，失败 0、无锚点结论 0 | **PASS** |
| T-05 缺口矩阵 | 主批次 B 报告 | `dimensions=["知识","方法","数据","情境"]`；20 单元格均含 `evidence_count`/`evidence_ids`/`support`/`refute`/`confidence`；可靠缺口 4（≥2）；选题 4 | **PASS**（另见 O-R2） |
| T-07 选题 | 主批次 B 报告 | 4 个选题（3~5）；四维评分为 1~5 整数且总分=分项和；每选题锚点非空且全部可回原文；`writingAdvice` abstract/intro/review/question 四节齐全（115~173 字） | **PASS** |
| T-09 导出 | 主批次 A/B `GET /api/tasks/:id/export` | 均 HTTP 200、`text/markdown`、`filename*` 中文名；五章节齐全；A：30 处 p.N 引文/10 条低置信度；B：42 处/6 条；审计区含模型、提示词版本、证据映射；无 Key 泄露 | **PASS** |
| T-12 进度 | 主批次 A/B 轮询 | B：完整六状态至 ready、stages 四阶段齐全、进度单调；A：走 gapless 分支、进度单调、状态不倒退（与 PIPE-3 一致） | **PASS** |
| T-01 健康检查 | `retest-v02-main.mjs` T-01 | HTTP 200；`ok=true`；`apiKeyLoaded=true`；`apiKeySource=.env`；health/启动日志无 Key 值、无 `sk-` 模式；日志含「DeepSeek API Key 已加载」「已启动」 | **PASS** |
| T-08 追问（2 轮） | 主批次 A 任务 `POST /api/tasks/:id/followups` | 「这批文献关于就业的主要发现是什么？」→ 4 个锚点、非拒答、锚点全可回原文；「这篇文章的作者是谁？」→ 明确拒答、0 锚点、给白话建议；`count=2`、`messages=4` | **PASS** |
| T-10 成本护栏 | `retest-v02-main.mjs` T-10：port 3131、`TASK_CHAR_BUDGET=1000` | 状态 `partial`；usage 4413/1000、`exceeded=true`、1 次调用即熔断；报告 note 含预算上限与「已交付已生成部分」；`missingSections=[缺口矩阵,候选选题,写作建议]`；导出含「注意：…预算」 | **PASS** |
| T-13 错误白话 | 主批次 A 服务 3 个坏请求 | 缺 uploadId→400「缺少 uploadId，请先上传文献。」；无效 uploadId→404「上传批次不存在，请重新上传。」；坏 JSON→400「请求 JSON 格式不正确，请刷新页面后重试。」 | **PASS** |

### PIPE-1 复测结论

**PASS（T-03 修复已验证）**。N01 的乱码文本层在预检阶段被判 `failed`，逐文件返回中文原因与白话建议，不再生成文本文件、不再送入证据抽取；正常中文 B2/N02 与英文 W01/W07 解析不受影响；58 篇全语料 49 ok/9 failed，逐篇对比 v0.1 仅 N01 `ok→failed`，无其他状态变化或回归。与 Dev 自检声称完全一致。

### 回归项结论

- **ready 路径无回归**：主批次 B（N02+B3+N34，3 篇干净同主题中文）走到 `ready`，T-04/T-05/T-07/T-09/T-12 全通过，选题/写作建议/导出链路正常。
- **建议组合 N02+B2+N34 未到 ready 属规则内分支**：三类文献各自形成独立子主题，行级跨文献支撑不足，可靠缺口=1，按 PIPE-3「可靠缺口<2 → 证据不足模式」进入 `gapless`。这不是 N01 乱码导致的降级（N01 未参与，预检 3/3、证据 10 条、锚点全通过），故不判失败，记为 **O-R1**；若主会话要求该组合必须 ready，应调整语料组合或另行明确阈值，而非要求 Dev 修缺陷。
- 关键用例 T-01/T-08/T-10/T-13 均通过；未发现新失败。
- **O-R2（沿用 v0.1 O-2，非本轮新增）**：实现按「子主题行内跨 ≥2 篇文献」判定可靠缺口；主批次 B 的 4 个可靠缺口中 3 个的缺口级锚点仅来自 1 篇文献。若按 PRD §2 术语表「可靠缺口 = ≥2 条独立文献锚点」严格解读，缺口级锚点不足；请 Accept 判定是否收紧。该行为 v0.1/v0.2 未变，本轮不计失败。
- **O-R3**：T-08 作者类拒答在检索阶段直接返回，不产生模型调用；正常追问消耗 1 次。

### 真实 API 调用次数

合计 **11 次**：

| 批次 | 次数 | 构成 |
| --- | --- | --- |
| 主批次 A（N02+B2+N34，gapless） | 4 | 证据抽取 3 + 缺口 1 |
| 主批次 A 追问（T-08） | 1 | 正常追问 1；作者拒答 0（检索阶段拒答） |
| 主批次 B（N02+B3+N34，ready） | 5 | 证据抽取 3 + 缺口 1 + 选题 1 |
| T-10 预算任务 | 1 | 首次证据抽取即熔断 |
| **主批次回归小计（A+B）** | **9** | 满足任务书「主批次 ≤10 次调用」 |
| **总计** | **11** | 含 T-08 1 + T-10 1 |

### 复测结论

- T-03 修复验证通过（PIPE-1 PASS）；建议组合下的 gapless 为 PIPE-3 合规分支，非修复回归；ready 路径已用另一组 3 篇干净同主题文献验证通过。
- 本轮未发现验收口径偏差；T-04/T-05/T-07/T-09/T-12 及关键用例全部通过。
- 按三权分立纪律，Test 不判定验收通过；以下勾选为「是否可提交 Accept」。

- [x] **全部通过 → 提交 Accept 验收**
- [ ] 存在失败 → 退回 Dev 修复并升版本号

**证据文件**：

- `tests/harness/artifacts/retest-boundary.json`（T-02/T-03 边界复测；N01 拒绝原因/建议）
- `tests/harness/artifacts/corpus-scan.json` 与 `tests/harness/artifacts/corpus-scan-v0.1-baseline.json`（58 篇复扫与 v0.1 基线逐篇差异）
- `tests/harness/artifacts/retest-v02-main.json`（主批次 A；T-01/T-08/T-10/T-13）
- `tests/harness/artifacts/retest-v02-ready.json`（主批次 B；T-04/T-05/T-07/T-09/T-12）
- `tests/harness/artifacts/logs/server-retest-*.log`（启动/运行日志，已确认无 Key 值）
- `mvp/data/tasks/` 保留任务：gapless `t_77086c34…`、ready `t_a4817699…`、预算 `t_04eb5151…`；对应 upload `5c8cc7d6…`、`c7393773…`、`ebf7f8d1…`

> 测试脚本变更仅限 `tests/harness/`：`retest-boundary.mjs` 将 N01 预期改为 failed（并加入 W01/W07 英文回归），新增 `retest-v02-main.mjs`、`retest-v02-ready.mjs`；未改动 `mvp/` 实现代码与验收标准。

## 6. 结论

- 用例 14 项：**13 PASS / 1 FAIL**；失败项为 **T-03 中文解析（PIPE-1）**。
- 失败可复现、影响明确：N01 类中文 PDF 的乱码文本层被预检放行，导致证据抽取 0 条，3 篇批次降级为 gapless。该问题不属于测试环境或 Key/网络问题。
- 其余核心链路（锚点、四维矩阵、证据不足、选题、追问、导出、护栏、删除、错误白话、故障路径）在适用批次上均通过。
- 按三权分立纪律，Test 不判定通过、不签发验收结论；本报告只陈述事实与验收口径偏差。

- [ ] 全部通过 → 提交 Accept 验收
- [x] **存在失败 → 退回 Dev 修复并升版本号**

**下一步**：退回 Dev 修复 T-03（N01 类 PDF 要么正确解析中文，要么预检阶段明确拒绝并给出中文原因/建议），升版本号后重跑 T-03 与 3 篇主批次；其余用例可作为回归基线。

## 7. 证据文件

| 文件 | 内容 |
| --- | --- |
| `D:\claude code\论文写作\tests\harness\artifacts\results.json` | 主套件 T-01~T-14 每例断言、样本、错误详情、用量 |
| `D:\claude code\论文写作\tests\harness\artifacts\happy.json` | 4 篇干净批次 T-04/05/07/12 补测详情、选题、状态序列 |
| `D:\claude code\论文写作\tests\harness\artifacts\retest-boundary.json` | T-02/T-03 零 API 复核、逐文件原因/建议、N01 乱码样本 |
| `D:\claude code\论文写作\tests\harness\artifacts\corpus-scan.json` | 58 篇语料逐篇页数/字符/中文比例/乱码标记 |
| `D:\claude code\论文写作\tests\harness\artifacts\logs\` | 主服务、预算服务、故障服务、干净批次、边界复核启动/运行日志（已确认无 Key 值） |
| `D:\claude code\论文写作\mvp\data\` | 保留 3 个测试任务供复核：3 篇 gapless（t_cfa9c56a…）、4 篇 ready（t_f6010f7f…）、invalid Key failed（t_2fae1e27…）；预算批任务已按 T-11 删除 |

> 测试脚本与产物均位于 `tests/harness/`，未改动 `mvp/` 实现代码。

## mvp-v0.3 UI 重设计回归（2026-11-29）

> 角色：Test（独立 Agent，与 Dev 独立）｜测试时间：2026-11-29 22:00–22:11（北京时间）｜被测版本：mvp-v0.3（`mvp/public/index.html`，1316 行，68,321 字节，sha256 `54cdd719df0a9cc4bda96a934a7a2fadf2eeaa50575afcd53994b8a161539136`）
>
> 范围：仅 UI 重设计回归（A 静态契约 / B 服务与浏览器 / C 功能回归）。`mvp/server.js`、`mvp/pipeline.js`、`mvp/public/index.html` 全程只读；未修改验收标准、CHANGELOG、`.env`/`.env.txt`；Key 全程未回显。
>
> 环境：Windows 10 19045｜Node v24.21.0｜Google Chrome 158.0.8127.36（headless=new）｜服务 `127.0.0.1:3140`，按任务书默认配置启动（未设置 `MAX_DOC_CHARS`）；`GET /api/health` HTTP 200、`apiKeyLoaded=true`、`apiKeySource=.env`（`mvp/.env.txt` 不存在，Key 实际在 `mvp/.env`）。测试结束已停止服务。
>
> 约束：真实 DeepSeek API 调用 **10 次 / 上限 10 次**，未超支；测试资产仅新增于 `tests/harness/`。

### 执行方式与证据

测试脚本（均在 `tests/harness/`）：

```bash
node tests/harness/v03-static.mjs        # A 组 + B1/B3/C3 静态部分
node tests/harness/v03-browser-ui.mjs    # B2/B3、C1、C3、C4（Chrome CDP）
node tests/harness/v03-b2-probe.mjs      # B2 DOM 重采 + 报告页/低置信度窄屏复测
node tests/harness/v03-e2e-ui.mjs        # C2 真实 UI 端到端（3 篇 PDF）
node tests/harness/v03-e2e-continue.mjs  # C2 续测：gapless 报告/导出/删除
node tests/harness/v03-c4-final.mjs      # 顶栏按钮补测 + 实现文件哈希
node tests/harness/v03-summarize.mjs     # 汇总逐用例 PASS/FAIL 与 API 计数
```

汇总证据：`tests/harness/artifacts/v03-summary.json`。原始数据：`v03-static.json`、`v03-browser.json`、`v03-b2-probe.json`、`v03-e2e.json`、`v03-e2e-continue.json`、`v03-c4-final.json`；截图目录 `tests/harness/artifacts/screens/`。

### A. 静态契约核对（不启动服务）

| 用例 | 目的 | 命令 / 步骤 | 实际输出摘要（证据） | 结果 |
| --- | --- | --- | --- | --- |
| A1 脚本零改动 | v0.3 与 v0.2 快照的 `<script>` 内容完全一致 | `v03-static.mjs`：正则提取单段 `<script>`，逐字节比较 + sha256 | 两文件 script 均 **30,310 字符**；sha256 均为 `403c298277a02cb7d7c60620a09c15288debf53c73708972e71c6bd629851443`；逐字节相等 `true`；与 Dev 声称值一致 | **PASS** |
| A2 控件契约不变 | `id`/`data-act`/按钮/输入/屏幕/弹窗/toast 数量与集合一致 | `v03-static.mjs`：剔除 `<style>`/`<script>` 后统计 DOM，另计脚本模板生成控件（排除 CSS 选择器） | id **45/45** 且集合相同；data-act **32/32** 且集合相同（22 个唯一值；DOM 25 + 模板 7）；`<button>` **32/32**（DOM 25 + 模板 7）；`<input>` **2/2**；`.screen` **4/4**；`.modal` **2/2**；`.modal-bg` **2/2**；toast **1/1** | **PASS** |
| A3 动作与引用全映射 | 每个 `data-act` 在 H 动作表有同名键；每个 `$("id")` 引用存在于 HTML | `v03-static.mjs`：解析 H 对象键（不执行函数体）+ 正则提取 `$()` 引用 | H 共 **23** 键；22 个 data-act **全部命中**（缺失 0）；`$()` 引用 **41** 个，**全部存在**（缺失 0）；H 中仅 `new-task` 未被 DOM 使用（无对应按钮/死链） | **PASS** |

### B. 服务与页面（静态 + 浏览器）

| 用例 | 目的 | 命令 / 步骤 | 实际输出摘要（证据） | 结果 |
| --- | --- | --- | --- | --- |
| B1 服务/页面静态 | `GET /` 200；4 屏 + 2 弹窗 + toast；零第三方 URL；无深色模式 | `node mvp/server.js`（PORT=3140）+ curl + `v03-static.mjs`/`v03-b2-probe.mjs` | HTTP **200**，响应 **68,321 字节**，与文件 sha256 一致；DOM 4 `.screen`（scr-dash/upload/progress/report）、2 `.modal-bg`/2 `.modal`、1 `#toast`；全文仅 `http://www.w3.org/2000/svg` 一个 http URL（SVG 命名空间；favicon 为 `data:,`），无外链字体/脚本/图片；无 `prefers-color-scheme`（仅 `prefers-reduced-motion`），`color-scheme:light`；断点 900/720/640 | **PASS** |
| B2 headless 浏览器四档 | 1280/720/640/390 加载首页截图；控制台错误 0 | `v03-b2-probe.mjs`：Chrome 158 headless，`Emulation.setDeviceMetricsOverride`，监听 `Runtime.consoleAPICalled`/`exceptionThrown`/`Log.entryAdded`/`Network.requestWillBeSent` | 截图 `v03-home-1280/720/640/390.png`；加载阶段控制台错误 **0**，异常 **0**，Log error **0**；外部请求 **0**；body `scrollWidth=clientWidth` 四档分别为 1280/720/640/390；视觉：浅色底 `rgb(246,248,251)`、学术蓝 `rgb(47,111,206)`、卡片圆角 16px + 柔和阴影、衬线中文标题；4 屏/2 弹窗/toast 均存在 | **PASS** |
| B3 视觉红线与窄屏 | 学术清新浅色；上传区仅视觉虚线、无拖放；页签/矩阵/聊天/弹窗窄屏无 body 横向溢出 | `v03-browser-ui.mjs` + `v03-b2-probe.mjs`：截图、computed style、拖放事件检查、逐页签 390px `scrollWidth/clientWidth` | 通过部分：上传区为 `div.upload-drop`，computed `border-style:dashed`（1px），`ondrop/ondragover/ondragenter` 均 null，脚本无 drag/drop 监听，file input 隐藏，选择按钮可点；390px 上传页无溢出；矩阵用 `.matrix-wrap` 内部横滚（body 380/380）、聊天宽 300px、锚点弹窗宽 340px、导出弹窗 390px 均无 body 溢出；截图整体为浅色学术风。**失败部分：低置信度页签 390px 下 body `scrollWidth=458 > clientWidth=380`，表格宽 433px，截图可见右侧裁切与横向滚动条**（`v03-report-low-390.png`）；其余 6 个页签 390px 均无溢出 | **FAIL** |

**B3 失败证据（事实）**

- 复现：复用 ready 任务报告 → 「低置信度清单」页签 → 视口 390px。
- 量测：`document.documentElement.scrollWidth=458`、`clientWidth=380`、`body.scrollWidth=458`；`#p-low table` 宽 433px；截图 `tests/harness/artifacts/screens/v03-report-low-390.png`。
- 源码事实：v0.3 `mvp/public/index.html` 第 287 行有 `#p-low td:first-child{white-space:nowrap}`；v0.2 快照无该规则（`grep p-low` 无 CSS 行）。
- 影响：违反本轮 B3「页签/矩阵/聊天/弹窗在窄屏无横向溢出（body 无水平滚动条）」。其余 6 个页签、矩阵、聊天、两类弹窗均通过。

### C. 功能回归

| 用例 | 目的 | 命令 / 步骤 | 实际输出摘要（证据） | 结果 |
| --- | --- | --- | --- | --- |
| C1 复用 ready 任务 | 列表渲染；7 页签数据；锚点弹窗；导出含引文；追问带锚点；10 轮/预算文案 | `v03-browser-ui.mjs`：任务 `t_a42bae99…`（47 篇，ready）→ 列表/报告/页签/锚点/导出/推荐追问；另全量校验报告 JSON 锚点 | 列表行「38/47 篇·报告可读」含查看报告/删除；7 页签名称完全一致，文本长度 141/2995/2459/48350/1770/3286/499，执行摘要 3 条；锚点弹窗 5 行含文献/页码/原句；导出 **72,236 字符、388 处 `p.N` 引文**，复制 toast「已复制到剪贴板」、下载 toast「已下载 .md 文件」并落盘；追问 GET 起始 0，点推荐追问 POST 1 次 → 第 1/10 轮、2 条消息、回答非拒答、**4 个锚点**，聊天锚点可下钻；10 轮上限/预算耗尽前端文案仍在；报告 JSON 全量锚点 **505 个，0 越界/0 缺字段** | **PASS**（功能口径；低置信度 390px 溢出计入 B3，不重复计） |
| C2 新建最小端到端 | 3 篇干净 PDF：预检→创建→轮询到 **ready**→7 页签→锚点→导出→删除 | `v03-e2e-ui.mjs`：UI 选 N02+B3+N34 → 上传预检 → 开始分析 → 进度/返回/查看进度/查看报告；`v03-e2e-continue.mjs`：gapless 报告/导出/删除 | 预检 3/3 通过（N02 23 页/29,549 字符、B3 13 页/19,528、N34 15 页/27,085），开始分析可用；任务 `t_ab2bab00…` 状态 `extracting 10→28→46 → gapping 68→82 → **gapless 100**`，证据 23 条、5 子主题×4 维、可靠缺口 0、选题 0、`missingSections=[候选选题,写作建议]`、`usage.calls=9`；进度页 4 阶段/100%/查看报告按钮可用，返回/查看进度/查看报告按钮均有响应；报告 7 页签均渲染（候选选题为空态+3 条扩充建议，写作建议为空态）；锚点 **101 个，0 越界/0 缺字段**；导出 HTTP 200 `text/markdown`、6,024 字符、23 处引文；删除后任务/报告/导出均 404、上传原文目录已删除、列表 2→1 行 | **FAIL**（未达任务书要求的 **ready**；7 页签中候选选题/写作建议因 gapless 为空，数据不齐全；实际 9 次 API 也超出 5~8 估算。报告/锚点/导出/删除等 UI 子项均通过） |
| C3 错误路径（零 API） | 非 PDF、<3 篇、>60 篇提示仍生效；逐文件失败中文原因 | `v03-browser-ui.mjs`：DOM.setFileInputFiles + 点击真实按钮 + toast 断言 | <3 篇：点上传后 toast「至少需要 3 篇文献（建议同主题 10 篇以上）」，未产生 uploadId；非 PDF：选择 `not-a-pdf.txt` 即 toast「「not-a-pdf.txt」不是 .pdf 文件，预检会失败」，与 N02+B3 组成 3 文件上传后逐文件结果「2 篇通过，1 篇失败」，失败原因「非 PDF 文件（扩展名不是 .pdf）」+ 建议「请把文件转换为 PDF 后重新上传」，开始分析禁用；重置弹确认框后 uploadId 清空；61 个文件时 toast「单任务最多 60 篇，已保留前 60 篇」，列表保留 60 篇 | **PASS** |
| C4 按钮/链接响应 | 列表/上传/进度/报告/导出/追问各按钮逐项响应 | `v03-browser-ui.mjs`、`v03-e2e-ui.mjs`、`v03-e2e-continue.mjs`、`v03-c4-final.mjs`：真实点击 + 截图/控制台断言 | 刷新（1→1 行）、新建（进入上传屏）、任务列表顶栏（上传→列表）、查看报告（打开报告）、查看进度（运行中任务→进度屏）、进度页返回/查看报告、报告 7 页签切换、锚点打开/关闭、导出打开/复制/下载/关闭、推荐追问（1 次 API）、追问按钮空输入 toast「请输入问题」、上传页选择（file-input click 计数 1）/移除（3→2）/重置/上传并预检/开始分析、删除（确认框→toast「任务已删除」→行消失）均响应；A3 已证明无 data-act 死链 | **PASS** |

**C2 失败证据（事实）**

- 输入：N02+B3+N34（任务书优先沿用组合），三篇预检均 `ok`，逐文件页数/字符见上。
- 终点：`gapless`（非 ready），`reliableGapCount=0`，`topics=0`，`missingSections=[候选选题,写作建议]`；任务 note 为「这批文献仅形成 0 个可靠缺口（少于 2 个），已进入证据不足模式…」。
- 用量：`usage.calls=9`、`chars=82,710`；服务日志记录的 4 个成功阶段为 3 篇证据抽取 + 缺口 1，差额 5 为调用内重试（`callJson` 每次尝试计数，日志只记录阶段成功）。
- 对照事实：v0.2 复测记录中同组合（N02+B3+N34）曾到 ready（4 可靠缺口、4 选题），但当时使用 `MAX_DOC_CHARS=3000`；本轮按任务书默认启动，未设置该变量。
- 按任务书「新建一轮最小端到端（仅 1 次）」未重跑；继续在现存 gapless 任务上完成报告/锚点/导出/删除核验，避免额外 API。

### 观察项（不计入失败，供 Accept/用户判断）

- **O-1（环境）**：任务书称 Key 在 `mvp/.env.txt`，实际该文件不存在；Key 在 `mvp/.env`，health 返回 `apiKeySource=.env`，10 次真实调用成功。Key 全程未回显。
- **O-2（API 成本）**：C2 单任务 9 次，超出任务书「约 5~8 次」1 次；加上 C1 追问 1 次，本轮总计恰为 10/10，未超硬上限，因此未重跑 C2。若需复测 C2，将超出本轮上限。
- **O-3（测试脚本）**：B2 首轮 DOM 采集的箭头函数漏调用 `()`，导致 `v03-browser-ui.mjs` 的 B2 组合判 false；已用 `v03-b2-probe.mjs` 修正并重采，最终 B2 数据来自该探针。属测试脚本缺陷，不影响产品结论。
- **O-4（测试数据）**：C3 的预检失败批次在 `mvp/data/uploads/2fe5dbe2-1f59-4fab-8192-3e13ea87dc4d/` 保留（2 篇通过、1 篇失败）；应用确认框明确「重新选择不会删除服务器上的临时文件」，故未手工删除。C2 任务删除后其 upload `f0951680…` 目录已随任务清除。
- **O-5（现有任务被测试写入）**：C1 按要求对用户留存的 ready 任务追加 1 条追问，该任务 `usage.calls` 84→85、`followups.count` 0→1；未删除该任务。
- **O-6（版本文件）**：测试结束后 `mvp/public/index.html` sha256 仍为 `54cdd719…`；`mvp/server.js`/`mvp/pipeline.js` 未被测试修改；`mvp/package.json` 版本仍为 0.2.0。

### 真实 API 调用次数

| 批次 | 次数 | 构成 / 证据 |
| --- | --- | --- |
| C1 复用 ready 任务追问 | 1 | 推荐追问 POST 1 次；现有任务 `usage.calls` 84→85、`followups.count` 0→1 |
| C2 新建 3 篇任务 | 9 | `usage.calls=9`、`chars=82,710`；日志成功阶段 3 篇证据抽取 + 缺口 1；差额 5 为调用内重试 |
| **合计** | **10** | 上限 10，未超支；预检/报告/导出/删除均无 DeepSeek 调用 |

### 本轮结论

- A 组：**3 PASS / 0 FAIL**。
- B 组：**2 PASS / 1 FAIL**（B3 低置信度页签 390px 横向溢出）。
- C 组：**3 PASS / 1 FAIL**（C2 未到 ready、7 页签数据不齐；C2 的 UI 子项通过）。
- 合计：**8 PASS / 2 FAIL**。
- 按三权分立纪律，Test 不判定通过、不签发验收结论；以上事实与证据交 Accept 验收、用户终裁。

**本轮关键证据路径**

- `D:\claude code\论文写作\tests\harness\artifacts\v03-summary.json`（逐用例 PASS/FAIL、API 计数、环境）
- `D:\claude code\论文写作\tests\harness\artifacts\v03-static.json`（A 组 + B1/B3/C3 静态）
- `D:\claude code\论文写作\tests\harness\artifacts\v03-browser.json`（B/C1/C3/C4 浏览器）
- `D:\claude code\论文写作\tests\harness\artifacts\v03-b2-probe.json`（B2 重采 + 390px 页签溢出定位）
- `D:\claude code\论文写作\tests\harness\artifacts\v03-e2e.json` / `v03-e2e-continue.json`（C2）
- `D:\claude code\论文写作\tests\harness\artifacts\screens\`（首页 4 档、上传、报告、矩阵、锚点/导出弹窗、C2 全过程截图；失败证据 `v03-report-low-390.png`）
- `D:\claude code\论文写作\tests\harness\artifacts\logs\server-v03.log`（启动/阶段日志，已确认无 Key 值）

## mvp-v0.4 复测记录（2026-11-29）

> 角色：Test（独立 Agent，与 Dev 独立）｜测试时间：2026-11-29 22:23–22:26（北京时间）｜被测版本：mvp-v0.4（`mvp/public/index.html`，1,317 行，68,375 字节，sha256 `77aaddedae5cf1f6ce3801706cbad15dc145eade288bb98ff3f552a9383fa004`）
>
> 范围：仅 R1 B3 修复独立验证（零 API）＋ R2 C2 同条件端到端复测（`MAX_DOC_CHARS=3000`，N02+B3+N34，仅 1 轮）＋ R3 快速回归（零 API）。`mvp/server.js`、`mvp/pipeline.js`、`mvp/public/index.html` 全程只读；未修改验收标准、CHANGELOG、`.env`/`.env.txt`；Key 全程未回显。
>
> 环境：Windows 10 19045｜Node v24.21.0｜Google Chrome 158.0.8127.36（headless=new）｜R1/R3 服务 `127.0.0.1:3141`（默认配置，未设 `MAX_DOC_CHARS`）；R2 服务 `127.0.0.1:3142`（`MAX_DOC_CHARS=3000`，启动日志含「证据抽取单篇文本截断：3000 字符（MAX_DOC_CHARS）」）。测试结束已停止全部服务，314x 无监听。
>
> 约束：R2 真实 DeepSeek API 调用 **5 次 / 上限 10 次**，仅 1 轮、未重跑；R1/R3 零 API。R1/R3 复用用户留存 ready 任务 `t_a42bae99…`（47 篇）。
>
> 测试脚本（均新增于 `tests/harness/`）：`v04-r1r3-ui.mjs`（R1+R3，Chrome CDP）、`v04-r2-ready.mjs`（R2，自启服务 + API + Chrome CDP）。证据 JSON：`v04-r1r3.json`、`v04-r2.json`；日志：`logs/server-v04-r1.log`、`logs/server-v04-r2.log`、`v04-r2.log`；截图 25 张（`screens/v04-*.png`）。

### R1：B3 修复独立验证（零 API）

| 用例 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| R1-S 静态 diff 与脚本哈希 | 仅允许版本注释 2 行 + `#p-low{overflow-x:auto}` 1 行；JS 未动 | `v04-r1r3-ui.mjs`：`diff -u versions/index_v0.3_1129.html mvp/public/index.html`；提取 `<script>` 逐字节比较 + sha256 | diff 共 2 hunk：删除 2 行（v0.3 版本注释 ×2）、新增 3 行（v0.4 版本注释 ×2 + `#p-low{overflow-x:auto}`），无其他改动；script 两版均 **30,310 字符**，sha256 均 `403c298277a02cb7d7c60620a09c15288debf53c73708972e71c6bd629851443`，逐字节相等 `true` | **PASS** |
| R1-390 窄屏页面与容器 | 页面级无横向滚动；`#p-low` 内表格完整可滚动；滚动到底最右锚点按钮完整落在容器内 | 390×844 → ready 任务报告 → 「低置信度清单」页签 | doc `scrollWidth=380 = clientWidth`、body `380=380`（无页面横滚）；`#p-low` computed `overflow-x:auto`，**scrollWidth 433 / clientWidth 330**（表格 433px）；`scrollLeft=103`（最大）时最右锚点按钮 rect **256–345** 完整落在容器 **25–355** 内；12 行 / 36 个锚点按钮；截图滚动前/后各 1 张 | **PASS** |
| R1-720 | body 无横向溢出 | 720×900 同一页签 | doc `710/710`、body `710/710`；`#p-low` 640/640（表格恰好容纳） | **PASS** |
| R1-640 | body 无横向溢出 | 640×900 同一页签 | doc `630/630`、body `630/630`；`#p-low` 580/580 | **PASS** |
| R1-1280 桌面 | body 无溢出；`#p-low` 不出现滚动条（表格自然占满） | 1280×900 同一页签 | doc `1270/1270`、body `1270/1270`；`#p-low` **scrollWidth 732 = clientWidth 732**（无滚动条），表格 732px 占满 | **PASS** |
| R1-CONSOLE 控制台 | 全流程控制台错误数 = 0 | CDP 监听 `Runtime.consoleAPICalled` / `exceptionThrown` / `Log.entryAdded` | console error 0、exception 0、Log error 0 | **PASS** |

### R2：C2 同条件端到端复测（真实 API，仅 1 轮）

启动方式与 v0.2 ready 复测一致：脚本 spawn `node server.js`，env `PORT=3142 HOST=127.0.0.1 MAX_DOC_CHARS=3000`，显式删除 `DEEPSEEK_API_KEY`（走 `.env`）。语料 N02+B3+N34。任务 `t_be91b0aa-24bd-4fd3-849e-1d59cf1d9412`；上传批次 `d19f5498-9eef-4266-8809-50719c334eb2`。

| 用例 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| R2-0 预检 | 三篇干净 PDF 预检 3/3 通过 | `v04-r2-ready.mjs` 上传 + 轮询预检 | passed=3 / failed=0；N02 23 页/29,549 字符；B3 13 页/19,528 字符；N34 15 页/27,085 字符 | **PASS** |
| R2-1 终态与状态机 | 终态必须 ready；状态/进度单调；API ≤10 | 创建任务后轮询至终态 | 状态 `parsing → extracting → gapping → topics → ready`；进度 `3,10,28,46,68,82,86,100` 单调；stages 四阶段齐全；用时 **18.8s**；`usage.calls=5`（≤10） | **PASS** |
| R2-2 报告 7 页签数据齐全 | 摘要/矩阵 5×4/选题 3~5 含四维评分/证据/低置信度/审计阶段/写作建议四节 | `GET /api/tasks/:id/report` | `status=ready, mode=full`；执行摘要 **3 条**（AI 对制造业就业总量促进但非线性与技能极化；区域溢出与机器人贸易渠道机制偏弱；最大空白在企业层面机制识别、技能极化测度、长时序微观数据）；缺口矩阵 **5 子主题 × 4 维 = 20 单元格**；可靠缺口 **4**；选题 **4** 个，四维评分 `[3/4/3/4]=14`、`[4/4/4/4]=16`、`[4/3/3/4]=14`、`[3/4/3/3]=13`；证据 **9 条**（3 篇各 3）；低置信度 **9 条**；审计阶段 `parsing/extracting/gapping/topics`；写作建议四节齐全（153/146/138/83 字） | **PASS** |
| R2-3 锚点无越界 | 证据/缺口/选题/低置信度/矩阵单元格锚点全量可回原文 | 逐锚点按 docIndex+page+quote 在解析文本中定位（严格/宽松归一化） | 证据 9 条 + 关联锚点 **67 个**全量回原文校验，定位失败 **0**、无锚点结论 **0**；分篇 3/3/3 | **PASS** |
| R2-4 导出含引文（API） | HTTP 200 + Markdown + 五章节 + 引文 + 无 Key | `GET /api/tasks/:id/export` | HTTP 200 `text/markdown`；**9,820 字符、41 处 `p.N` 引文**；五章节齐全（缺口矩阵/文献证据/低置信度/审计区/写作建议）；含「原句：「」」；无 Key 泄露 | **PASS** |
| R2-5 浏览器 7 页签 | 7 页签均渲染且计数与报告 JSON 一致 | Chrome 1280×900：列表 → 查看报告 → 逐页签 | 7/7 激活且非空，文本长度 146/1882/1735/1530/703/513/569；摘要 3 条；矩阵 30 个 `mcell`（5×5+表头）；选题 4；证据 9 个 `.finding`；低置信度 9 行表体（tableRows 10 含表头）；审计 8 行含「文献解析/模型与提示词」；写作建议 5 个标题（含四节） | **PASS** |
| R2-6 锚点弹窗抽样 | 抽 3 条锚点验证页码/原句一致、无越界 | 点击 `#p-evi .anchor-btn` 3 条（首/中/末） | 3 条均打开弹窗，含文献/题名/页码/结论/原句摘录；按钮 `p.1` 与弹窗页码 `p.1` 一致；弹窗表格位于视口内；关闭正常。注：3 条均落在 p.1（证据排序），全量越界校验见 R2-3 | **PASS** |
| R2-7 浏览器导出弹窗 | 打开/关闭；Markdown 含引文与五章节 | 点击「导出报告（Markdown）」→ 检查 `#md-out` → 关闭 | 打开/关闭 `true/true`；**9,820 字符、41 处 `p.N` 引文**；五章节 5/5；含原句 | **PASS** |
| R2-8 删除与上传目录清除 | UI 删除任务；task/report/export 404；上传原文目录清除 | 返回列表 → 删除（确认框自动确认）→ 核对文件系统与 API | toast「任务已删除」；列表 2→1 行；task/report/export 均 **404/404/404**；上传目录 `uploads\d19f5498-…` 存在 true → **false** | **PASS** |
| R2-9 控制台零错误 | R2 UI 全流程控制台错误数 = 0 | 同 R2-5~R2-8 | console error 0、exception 0、Log error 0 | **PASS** |

### R3：快速回归（零 API，复用 R1 的 ready 任务）

| 用例 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| R3-1 报告 7 页签切换 | B3 修复未波及其他区块；数据仍齐全 | 1280×900 逐页签点击 + 计数 | 7/7 激活且非空；文本长度 141/2995/2459/48350/1770/3286/499；摘要 3 条；矩阵 35 个 `mcell`（6 子主题×5+表头）；选题 5；证据 296 个 `.finding`；低置信度表体 12 行；审计 8 行；写作建议 5 个标题；每页签截图 | **PASS** |
| R3-2 锚点弹窗 | 打开/关闭；页码与原句一致 | `#p-evi` 抽首/中/末 3 条锚点 | 3 条按钮 p.1/p.9/p.15 与弹窗页码一一对应；原句长度 28/142/187 字符；弹窗含文献/页码/原句；表格在视口内；关闭正常 | **PASS** |
| R3-3 追问输入区与推荐追问 | 输入框可用；推荐追问按报告渲染 | 检查 `#ask-input`、`#followup-chips`（不点击，零 API） | 输入框存在且未禁用，placeholder「例如：这个缺口有哪些文献依据？」；推荐追问 **4 个**，与 `recommendedQuestions=4` 一致，均带 `data-q`；计数显示「1」（v0.3 遗留 1 轮，本轮未新增） | **PASS** |
| R3-4 导出弹窗打开/关闭 | 导出内容仍含引文与章节 | 点击导出 → 检查 `#md-out` → 关闭 | 打开/关闭正常；**72,236 字符、388 处 `p.N` 引文**；五章节齐全；与 v0.3 C1 数值一致 | **PASS** |
| R3-5 控制台零错误 | B3 修复未引入前端错误 | 同 R3-1~R3-4 | console error 0、exception 0、Log error 0 | **PASS** |

### 真实 API 调用次数与用量

| 批次 | 次数 | 构成 / 用量 |
| --- | --- | --- |
| R2 新建 3 篇任务 | **5** | 证据抽取 3 + 缺口 1 + 选题 1；`usage.chars=24,457`、`promptTokens=9,651`、`completionTokens=3,350`、预算 3,000,000 字符未超 |
| R1 / R3 | **0** | 仅 GET 任务/报告/导出与浏览器渲染；未点击推荐追问、未新建任务 |
| **合计** | **5 / 10** | 仅 1 轮，未重跑 |

### 本轮结论（事实）

- R1：**6/6 PASS**（B3 修复独立验证通过；390 页面无横滚、`#p-low` 内部滚动且最右锚点完整可见；720/640/1280 无页级溢出；桌面无滚动条；diff 仅允许 3 行；script 哈希不变；控制台 0）。
- R2：**10/10 PASS**（同条件 `MAX_DOC_CHARS=3000` 下 N02+B3+N34 到 **ready**；7 页签数据齐全；67 个锚点全量 0 越界；导出含 41 处引文；删除后上传目录清除；控制台 0）。
- R3：**5/5 PASS**（7 页签、锚点弹窗、追问区、导出弹窗均正常，B3 修复未波及；控制台 0）。
- 合计：**21 PASS / 0 FAIL**。按三权分立纪律，Test 不判定通过、不签发验收结论；以上事实与证据交 Accept 验收、用户终裁。

### 观察项（不计入失败）

- **O-V4-1（环境）**：`mvp/.env.txt` 仍不存在，Key 实际在 `mvp/.env`；health `apiKeySource=.env`、`apiKeyLoaded=true`（同 v0.3 O-1）。Key 全程未回显，R2 日志无 `sk-` 模式、无 Key 内容。
- **O-V4-2（抽样覆盖）**：R2-6 的 3 条 UI 锚点抽样恰好均为 p.1（证据页序），页码一致性通过；越界结论以 R2-3 的 67 个锚点全量回原文校验为主，并由 R3-2 在 47 篇任务上补抽 p.1/p.9/p.15，均通过。
- **O-V4-3（测试脚本）**：R1 首次静态判定把第二条版本注释（「v0.4 · 学术清新设计系统」不含日期）误判为不允许改动；修正允许规则后重跑 R1/R3（零 API），最终结果来自重跑。属测试脚本缺陷，不影响产品结论。
- **O-V4-4（只读与清理）**：测试期间未修改 `mvp/server.js`、`mvp/pipeline.js`、`mvp/public/index.html`；`index.html` sha256 保持 `77aadded…`。R2 任务与上传目录已按要求删除；原有 ready 任务 `t_a42bae99…` 未删除（仅读取），其 `followups.count` 仍为 1（v0.3 遗留），本轮无新增调用。

**本轮关键证据路径**

- `D:\claude code\论文写作\tests\harness\artifacts\v04-r1r3.json`（R1 静态/四档量测/控制台 + R3 页签/锚点/追问/导出）
- `D:\claude code\论文写作\tests\harness\artifacts\v04-r2.json`（R2 预检/状态机/报告/67 锚点/导出/UI/删除/用量）
- `D:\claude code\论文写作\tests\harness\artifacts\v04-r2.log`、`logs\server-v04-r2.log`（R2 时间线与 `MAX_DOC_CHARS=3000` 启动证据，无 Key）
- `D:\claude code\论文写作\tests\harness\artifacts\logs\server-v04-r1.log`（R1/R3 服务启动/请求日志，无 Key）
- `D:\claude code\论文写作\tests\harness\artifacts\screens\v04-r1-low-390.png` / `-390-scrolled.png` / `-720.png` / `-640.png` / `-1280.png`（R1 失败项修复证据）
- `D:\claude code\论文写作\tests\harness\artifacts\screens\v04-r2-tab-*.png`、`v04-r2-anchor-modal-1280.png`、`v04-r2-export-modal-1280.png`（R2 全过程）
- `D:\claude code\论文写作\tests\harness\artifacts\screens\v04-r3-tab-*.png`、`v04-r3-anchor-modal-1280.png`、`v04-r3-followup-1280.png`、`v04-r3-export-modal-1280.png`（R3）
- `D:\claude code\论文写作\tests\harness\v04-r1r3-ui.mjs`、`v04-r2-ready.mjs`（本轮测试资产；未改动实现代码）

## mvp-v0.5 测试记录（2026-11-30）

> 角色：Test（独立 Agent，与 Dev 独立）｜测试时间：2026-11-30 06:35–07:10（北京时间）｜被测版本：mvp-v0.5（`mvp/server.js` v0.3、`mvp/pipeline.js` v0.3、`mvp/public/index.html` v0.5）
>
> 实现文件 SHA-256：`server.js a734454c6c82854a71e01c0e1811f270d8675fb9aed2d7bcdf5b6dca266f01eb`；`pipeline.js 4cb1a5450df721b5d425df9ae544dabb65b524791cf98d65da91ee451d14d4f3`；`index.html 2df948a15fdf8fc913729b4f278f665b833230b0a6e9d45753335413168ad697`（测试前后未变；三文件只读）。
>
> 环境：Windows 10 19045｜Node v24.21.0｜Google Chrome 158.0.8127.38（headless=new）｜DeepSeek Key 在 `mvp/.env`（health `apiKeyLoaded=true/apiKeySource=.env`；全程未回显，日志扫描无 `sk-` 模式）｜测试端口 3161/3162/3163/3164，结束已停止，无 LISTEN 残留。
>
> 范围：`07-开发计划.md` v0.1 §4 的 V1~V13 + REG，以及 M0 U1~U4、V4。实现代码、验收标准、`.env`、CHANGELOG 均未修改。测试资产只新增于 `tests/harness/`；除 G5-11 对 `mvp/data` 做只读核验（前后哈希 0 变化）外，其余全部在 `MVP_DATA_DIR` 沙箱运行。
>
> 真实 API：**6 次 / 红线 6**（端到端 pipeline 5 + BM25 同义命中 1）；端到端仅 1 轮、未重跑；其余全部零 API。预算分配与调用明细见 §3。
>
> 版本留痕：追加本节前已核对 `versions/report_v0.4_1129.md` 与 `tests/report.md` 当前文件 sha256 均为 `65a8abbaaefe55b028312b69ffb5eab6c99bcb99a0ddbcd75ef0e46bd263dea2`（v0.4 快照一致）。CHANGELOG 对照表 `tests/report.md` 升 v0.5 及记录属主会话收口动作，Test 未越权修改 CHANGELOG。

### 0. 执行方式与测试口径说明

测试脚本（均在 `tests/harness/`，可复跑；本节所有结论来自以下脚本的实际输出）：

```bash
node tests/harness/v05-test-static.mjs       # G0 静态/台账/实现语义（0 API）
node tests/harness/v05-test-ops.mjs          # G4 V1/V2/V5/V6/V7，MVP_DATA_DIR 沙箱（0 API）
node tests/harness/v05-test-api.mjs          # G1 端到端（仅 1 轮）+ G2 + G5 API 路径（6 次 API）
node tests/harness/v05-test-v13-recheck.mjs  # V13 零 API 复算修正（不重跑端到端）
node tests/harness/v05-test-browser.mjs      # G1/G2/G3/G5 前端与 M0（0 API，headless Chrome）
node tests/harness/v05-test-ui-recheck.mjs   # 3 条脚本缺陷的零 API 定向复核
node tests/harness/v05-test-reg-old.mjs      # G5 v0.4 旧数据只读兼容（0 API）
```

- **端到端**：`MAX_DOC_CHARS=6000`，N02+B3+N34 上传→预检 3/3→任务 `t_9005076b-fe25-4877-ac30-8746b54e4047`→轮询终态 **ready**（21s、进度 100%、pipeline 5 次、证据 11、可靠缺口 2、选题 4、写作建议四节）。未落入 gapless 边界，未重跑。
- **gapless 边界**：另用 Dev run1 的 gapless 既有任务副本（`t_8646c42e…`，3 篇/证据 10/可靠缺口 1）零 API 核验 V13 与证据不足提示；run2 ready 副本（`t_429791d8…`）用于 G2 与 ready 补证。
- **V2/V6 真实长时场景**：真实等 45 分钟、真实杀进程中断抽取不可行（成本/时长），按任务书改用构造路径：V2 构造 `startedAt` 46 分钟前 + `TASK_TIMEOUT_MIN=0.5` 验证启动判定与 partial 交付；V6 用真实 ready 任务副本改 `topics` 阶段验证「已完成阶段不重复调用」，并构造上传目录缺失任务验证 failed 说明。未真实杀进程中断抽取。
- **V8 计时**：按本轮任务书「1 个问题计时」口径；因 6 次红线，唯一 1 次带 API 追问落在 run2 既有任务（同一 `/followups` 接口，971ms），未在 G1 任务重复调用；07 计划「10 次采样 P95」未由 Test 独立完成（Dev 5 样本 max 1411ms/avg≈940ms 可作参考）。
- **沙箱隔离**：G1/G2/G3/G5 主沙箱 `tests/harness/artifacts/v05-data-main`；端到端测试任务在报告/导出/删除核验后已删除，历史任务未删。G5 旧数据核验使用默认 `mvp/data` 的只读服务（禁用清理：`DATA_RETENTION_HOURS=9999`），任务/报告 JSON 前后哈希 0 变化。

### 1. 用例与结果

#### G0 静态与台账（5/5 PASS，0 API）

| 编号 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| G0-1 | 三文件语法 | `node --check mvp/server.js`、`node --check mvp/pipeline.js`；提取 `index.html` 内联 `<script>` 后 `node --check` | server=true、pipeline=true、inline=true、script 块 1 个 | **PASS** |
| G0-2 | 依赖仍 3 项 | 读取 `mvp/package.json` | `express`、`multer`、`pdfjs-dist`（3 项） | **PASS** |
| G0-3 | 零第三方 URL | 正则扫描 `index.html` 的 http(s) URL、script src、link/img 外链、CSS 远程 url | 仅 `http://www.w3.org/2000/svg`（SVG 命名空间）；script src=0；link/img 外链=0；CSS 远程=0；`data:` URI=2 | **PASS** |
| G0-4 | 台账与快照 | 读 `CHANGELOG.md` 对照表/记录、`dialog.md`、`versions/` | server/pipeline/index 三行 v0.3/v0.3/v0.5=true；v0.5 记录=true；快照 `server_v0.2_1129.js`(25,311B)、`pipeline_v0.2_1129.js`(79,868B)、`index_v0.4_1129.html`(68,375B) 均在；Dev 开发记录与交付核验记录均在 | **PASS** |
| G0-5 | 实现语义静态核对 | 对 server/pipeline/index 断言 17 组标记（配置项、V1~V13、FOLLOWUP_LIMIT=10、预算护栏、导出/引导等） | 17/17=true（ttl/v1/v2/v5/v6/v7/v3/v4/v8/v9/v10/v11/v12/v13/v13Sync/followupLimit/budgetGuard） | **PASS** |

#### G1 端到端（23/23 PASS；真实 API 5 次）

| 编号 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| G1-0 | 健康与预算口径 | `GET /api/health` | `apiKeyLoaded=true`、source=.env；预算 2,100,000 tokens/≈¥3；`MAX_DOC_CHARS=6000` 由启动日志确认 | **PASS** |
| G1-1 | 预检 | `v05-test-api.mjs` 上传 N02+B3+N34 并轮询预检 | 3/3 通过：N02 23 页/29,549 字符；B3 13 页/19,528；N34 15 页/27,085 | **PASS** |
| G1-2 | 终态 | 创建任务并轮询至终态 | `ready`，21s，进度 100%，pipeline calls=5，证据 11，可靠缺口 2，有报告=true | **PASS** |
| G1_V12 | 作者字段贯通 | 检查 report 的 evidence/docs/gap/topics/summary/lowConfidence 锚点与 MD/HTML | 证据作者非空 11/11；docs 作者 3/3（朱嘉蔚/龙莹/林欣）；选题/缺口/摘要/低置信度锚点缺作者 0；MD 作者行 3；HTML 锚点作者格式 32/32 | **PASS** |
| G1_V13 | 可靠缺口口径 | 按 `docName|page|quote` 去重复算 cell 锚点（≤5）+ 行锚点（≤4），与矩阵/清单/统计逐项比对 | 可靠缺口 2（复算 2）；每个可靠缺口 ≥2 篇不同文献；矩阵 cell.reliable/supporting_docs 与清单一致；口径差异 0 | **PASS** |
| G1_V10 | 摘要绑定编号 | 检查 3 点 evidenceIds/numbers/anchors 映射与编号点击 | 3/3 点绑编号；样例 `[[2,5,8],[3,6],[8,5]]`；每点 anchors 数与编号数一致 | **PASS** |
| G1_V9 | token/人民币 | 检查 usage 复算、定价常量、预算与审计口径 | 5 次调用；15,295+3,686=18,981 tokens；≈¥0.0601（公式一致）；预算 2,100,000 tokens/≈¥3；输入¥2/输出¥8；字符数 35,394 保留为辅助；审计区含「以官网账单为准」 | **PASS** |
| G1-3 | ready 选题 | report.topics 数量/四维评分/总分/作者锚点/评分依据 | 4 个选题；评分 `3/4/3/4=14`、`4/4/4/4=16`、`3/3/3/4=13`、`4/4/4/3=15`；每条均有作者锚点与评分依据 | **PASS** |
| G1-4 | ready 写作建议 | 检查四节非空 | 四节长度 abstract 128 / intro 149 / review 147 / question 147 | **PASS** |
| G1-6 | MD 导出 | `GET /api/tasks/:id/export` 并检查 | HTTP 200，9,661 字符；章节 5/5；作者行 3；编号锚点行 11；`[n]` 18；`预计成本` 在 | **PASS** |
| G1-7 | HTML 导出静态 | `GET /export/html` 检查 7 节、外链、作者、低置信度、成本 | HTTP 200，20,156 字节；7 节=7；外链属性 0；锚点 32（作者（年份）格式 32）；低置信度节在；成本在 | **PASS** |
| G1-V3 | HTML 离线打开 | 保存导出文件后以 `file://` 在 headless Chrome 打开 | 7 节齐全；h2=7；锚点 32；作者格式 32/32；外部资源 0；HTTP 请求 0；页级横滚 false；控制台错误 0；正文 9,694 字符 | **PASS** |
| G1-8 | gapless 边界（run1 副本） | 读取 run1 gapless 报告并复算 V13 | reliable=1<2；mode=gapless；topics=0；note 含「证据不足」；missingSections 含候选选题/写作建议；扩充建议 4 条；V13 口径差异 0 | **PASS** |
| G1-V8 | 追问时延 | 单次带 API 追问计时（红线内） | 未在 G1 重复调用；同一追问接口在 run2 任务实测 **971ms**（≤15s）；见 §5 采样限制 | **PASS** |
| G1-9 | API 预算 | 汇总 pipeline usage.calls + 追问增量 | 真实 API 6 次 = pipeline 5 + 追问 1；未超 6；端到端仅 1 轮 | **PASS** |
| G1-UI_7tabs | 前端 7 页签与作者锚点 | headless Chrome 打开 G1 报告（原任务删除前） | 7 页签；摘要 3 点；编号按钮 7；完整锚点 43/43 为「作者（年份） · p.X」（另 7 个为摘要 `[n]` 导航按钮，共 50 个 anchor-btn） | **PASS** |
| G1-UI_summary_ref | 摘要编号可点开锚点 | 点击摘要 `[n]` | 锚点弹窗打开，含作者、页码、原句摘录、p.N | **PASS** |
| G1-UI_topics | 选题页四维评分与作者锚点 | 打开候选选题页签 | 4 张选题卡；每卡四维评分 + 总分 X/20；依据锚点带作者 | **PASS** |
| G1-UI_writing | 写作建议四节 | 打开写作建议页签 | ①摘要框架 ②引言结构 ③文献综述提纲 ④研究问题表述 均在 | **PASS** |
| G1-UI_audit | 审计区 token/成本 | 打开审计区读取文本 | 含「token 口径」「预计成本」「≈¥」「字符数（辅助）」「以官网账单为准」 | **PASS** |
| G1-UI_matrix | 矩阵可靠缺口统计 | 读取矩阵统计行 | 子主题 5；可靠缺口 2；潜在缺口 5 | **PASS** |
| G1-UI_export | 导出弹窗 MD/HTML 入口 | 点击「导出报告」 | 弹窗打开，9,661 字符；作者行 3；作者+年份编号锚点；`[n]` 18；HTML 按钮在 | **PASS** |
| G1-UI_delete | 删除与目录清除 | 在列表点击本测试任务「删除任务」（自动确认） | toast「任务已删除，报告与上传原文已一并删除。」；列表行消失；API GET 404；上传目录、报告 JSON、任务 JSON 均清除（上传批 `90532a69-aec5-47d5-9eba-89a2ae3003cb`） | **PASS** |

#### G2 复用任务（14/14 PASS；真实 API 1 次）

> 使用 Dev run2 ready 任务副本 `t_429791d8-898c-4aed-95f1-2ab27d5ebe42`（3 篇/证据 10/可靠缺口 2/选题 4），不修改用户原任务。任务累计调用从 8 起算（Dev 历史），本轮增量 1。

| 编号 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| G2-1 | 7 类数据齐全 | `GET /report` | status=ready、mode=full；摘要 3、矩阵 4 行、可靠缺口 2、选题 4、证据 10、低置信度 2、写作建议四节 | **PASS** |
| G2_V12 | 锚点含作者 | 检查证据/选题/缺口/摘要/低置信度 | 证据作者非空 10/10；docs 3/3；缺作者锚点 0 | **PASS** |
| G2_V10 | 摘要编号映射 | 检查 3 点编号 | 3/3；样例 `[[4,7,2],[5,9,3],[4,8,10]]` | **PASS** |
| G2_V13 | 可靠缺口口径 | 零 API 独立复算 | 可靠缺口 2；均 ≥2 独立文献；口径差异 0 | **PASS** |
| G2-2 | MD 导出含作者/编号 | `GET /export` | HTTP 200，8,052 字符；作者行 3；作者+年份编号锚点行 10；`[n]` 19；章节齐全 | **PASS** |
| G2-3 | 10 轮上限 | 对构造 `followups.count=10` 任务 POST 追问 | HTTP 400「追问已达 10 轮上限（本任务）…」；usage.calls 8→8（0 API） | **PASS** |
| G2-4 | 预算耗尽 | 对构造超预算任务 POST 追问 | HTTP 429「本任务 API 用量已达预算上限（预计成本 ≈¥6.00）…」；usage.calls 8→8（0 API；¥6.00 为构造值） | **PASS** |
| G2-5 | 无关问题拒答 | POST「今天北京天气怎么样？」 | refused=true；锚点 0；usage.calls 8→8（0 API）；拒答文案建议改问文献问题 | **PASS** |
| G2-6 | BM25 同义命中 | POST「智能化技术会不会让制造业的工人岗位变少？」并计时 | HTTP 200；**971ms**；refused=false；锚点 1（作者 林欣）；任务累计 calls 8→9（增量 1，唯一 1 次 BM25 API） | **PASS** |
| G2-UI_7tabs | 前端 7 页签/锚点作者 | 打开 run2 报告 | 7 页签；摘要 3；编号按钮 9；证据条 10；完整锚点 37/37 为作者格式（另 9 个 `[n]` 导航按钮，共 46） | **PASS** |
| G2-UI_summary_ref | 摘要编号点击 | 点击摘要 `[n]` | 锚点弹窗含作者/页码/原句 | **PASS** |
| G2-UI_export | 导出弹窗作者/编号 | 点击导出读取 MD | 8,052 字符；作者行 3；作者+年份编号锚点；`[n]` 19 | **PASS** |
| G2-UI_limit | 10 轮上限前端文案 | 打开 count=10 任务报告并触发追问 | 计数 10/10；输入/按钮禁用；placeholder「本任务追问已达 10 轮上限」；toast 同步（0 API） | **PASS** |
| G2-UI_budget | 预算耗尽前端文案 | 打开超预算任务报告并触发追问 | 输入/按钮禁用；placeholder「本任务 API 预算已用尽，无法继续追问」；toast 同步（0 API） | **PASS** |

#### G3 M0 UI（18/18 PASS，0 API）

| 编号 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| G3-V4 | 首访引导 | 首访→关闭→刷新→「使用说明」重开 | 首访弹窗=true；3 步；3 术语；`localStorage gapminer_guide_v1=1`；刷新不再弹；顶栏可重开 | **PASS** |
| G3-U1 | 顶栏两级与唯一主按钮 | DOM/样式检查 | 顶栏=品牌区+导航区两级；次级入口「任务」「使用说明」；主按钮「＋ 新建分析任务」；全站新建入口=1、列表页内=0；navlink 透明 vs primary 学术蓝 `rgb(47,111,206)` | **PASS** |
| G3-U1_mobile | 390px 顶栏 | 390×844 | 新建按钮可见，right=281/390，宽 118，页面无横向滚动 | **PASS** |
| G3-U2 | 任务分组与卡片层级 | 构造进行中任务 + 6 个已结束任务 | 分组「进行中」1 /「已结束」6；每卡有状态徽章、进度条、主操作；删除为次级 text-btn；阶段完成度标注在 | **PASS** |
| G3-U2_empty | 空状态引导 | 空数据服务（3162） | 显示「还没有分析任务」+「点击顶栏『＋ 新建分析任务』…3~60 篇…」+ 主按钮在 | **PASS** |
| G3-U3_1280 | 布局 | ready 任务报告→矩阵页签，1280×900 | 页级横滚 false；主列 752px；追问栏 320px；无重叠；7 页签可见；矩阵在列内；25 格；追问可用 | **PASS** |
| G3-U3_1180 | 布局 | 1180×900 | 无横滚/无重叠；主列 742px；追问栏 320px；7 页签可见；矩阵 25 格 | **PASS** |
| G3-U3_1024 | 布局 | 1024×900 | 无横滚/无重叠；主列 586px；追问栏 320px；7 页签可见；矩阵 25 格 | **PASS** |
| G3-U3_900 | 布局 | 900×900 | 无横滚/无重叠；主列 820px；追问栏堆叠 820px；7 页签可见；矩阵 25 格 | **PASS** |
| G3-U3_768 | 布局 | 768×900 | 无横滚/无重叠；主列/追问栏均 688px 堆叠；7 页签可见；矩阵 25 格 | **PASS** |
| G3-U3_390 | 布局 | 390×844 | body 380=380 无页级横滚；主列 330px、追问栏 330px 堆叠；7 页签可见；矩阵容器 780/330 可滚，`scrollLeft=450` 到底末列 right=355=容器右缘；追问输入/按钮可用 | **PASS** |
| G3-U3_tabs_1280 | 页签可达 | 逐一点击 7 页签 | 7/7 激活且宽度 752px | **PASS** |
| G3-U3_tabs_390 | 页签可达 | 390px 逐一点击 | 7/7 激活且宽度 330px | **PASS** |
| G3-U4_gapless | gapless 终态 | run1 副本进度页 | 进度条 warn；填充色 `rgb(178,106,5)`（琥珀）；100%；标注「阶段完成度」；note「证据不足模式：未生成候选选题」；候选选题步骤「未执行（证据不足）」 | **PASS** |
| G3-U4_gapless_topics | gapless 候选选题页签 | 打开报告候选选题 | 模式「（证据不足模式）」；含证据不足模式文案；选题卡 0 | **PASS** |
| G3-U4_ready | ready 终态 | run2 副本进度页 | 进度条 ok；填充色 `rgb(31,138,76)`（绿）；100%；「阶段完成度」；「分析完成 · 报告已生成」；四阶段全 done | **PASS** |
| G3-U4_failed | failed 终态 | 构造失败任务进度页 | 进度条 bad；填充色 `rgb(196,61,61)`（红）；「阶段完成度」；note/详情含「任务失败：…失败原因…」；候选选题「未执行（任务失败）」 | **PASS** |
| G3-REG_console | 控制台 | 全 UI 流程监听 | consoleErrors=0、exceptions=0、logErrors=0 | **PASS** |

#### G4 M1 运维路径（10/10 PASS，0 API）

> 沙箱 `tests/harness/artifacts/v05-data-ops`；启动配置 `CLEANUP_INTERVAL_MIN=0.05`、`DATA_RETENTION_HOURS=0.01`、`TASK_TIMEOUT_MIN=0.5`、`WATCHDOG_INTERVAL_SEC=1`。用户 `mvp/data` 未触碰。

| 编号 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| G4-0 | 配置项可注入 | `GET /api/health` | ops={cleanupIntervalMin:0.05, retentionHours:0.01, taskTimeoutMin:0.5, watchdogIntervalSec:1} | **PASS** |
| G4-V2 | 启动判定超时+partial | 构造 startedAt 46 分钟前、status=topics 的任务，启动服务 | status=failed；timedOut=true；note/error 含「任务超时（超过 0.5 分钟硬上限）」；hasReport=true；report HTTP 200、mode=partial、missingSections=[候选选题,写作建议] | **PASS** |
| G4-V6_resume | 重启续跑不重复调用 | 复制真实 run2 任务，status=topics 且 gap/topics 已完成、上传 texts 齐全，启动服务 | 续跑至 ready；hasReport=true；usage.calls **8→8**；日志含「续跑：复用缺口矩阵，可靠缺口 2 个」「续跑：复用 4 个候选选题」「启动续跑：1 个 active 任务已恢复」（task detail 不返回 topics 字段，以日志+报告为证） | **PASS** |
| G4-V6_missing | 目录缺失→failed 说明 | 构造 active 任务但上传目录不存在，启动服务 | status=failed；note「服务重启后无法续跑：任务文件缺失（上传目录）。请重新提交文献。」 | **PASS** |
| G4-V1_cleanup | 启动清理 | 沙箱造 25h 前 ready、25h 前 failed、25h 孤儿上传、新鲜 ready，启动服务 | 旧 ready/old failed GET=404；孤儿目录已删；新鲜任务 200 且上传保留；cleanup.log 有序记录删除任务/孤儿批次 | **PASS** |
| G4-V1_periodic | 定时清理 | 启动后新增 25h 前 ready 任务，等待 3s 周期 | 任务 404；上传目录删除；日志含「删除任务 t_v05_timer」 | **PASS** |
| G4-V5 | SHA-256 同批去重/跨批提示 | 上传 [dup1.pdf, dup2_same.pdf(同内容), other.pdf]，再单独上传 dup1.pdf | 同批 passed=2/failed=1；重复文件「与第 1 篇《dup1.pdf》内容相同，已跳过」；跨批 notice「24 小时内已上传过相同内容（《N02…》），本批仍按独立文件处理」 | **PASS** |
| G4-V7_409 | 删除被占用→409+建议+保留 | PowerShell `FileShare.None` 独占上传目录文件，DELETE 任务 | HTTP 409；message「删除失败：文件可能被占用或权限不足（EBUSY）。请关闭正在打开这些文件的程序…任务仍保留在列表中，可再次删除。」；任务 GET=200 | **PASS** |
| G4-V7_retry | 解除后重试成功 | 释放锁后再次 DELETE | HTTP 200；任务 GET=404；上传目录已清除 | **PASS** |
| G4-8 | 日志不泄露 Key | 扫描运维日志 | 1,315 字符；无 `sk-` 模式 | **PASS** |

#### G5 REG 回归（16/16 PASS，0 API）

| 编号 | 目的 | 命令 / 步骤 | 实际输出摘要 | 结果 |
| --- | --- | --- | --- | --- |
| G5-1 | <3 篇拦截 | 上传 2 篇 PDF 预检后建任务 | 预检 passed=2；POST `/api/tasks` HTTP 400「至少需要 3 篇文献（建议同主题 10 篇以上）…」 | **PASS** |
| G5-2 | 非 PDF 提示 | 上传 N02+B3+`v05-notpdf.txt` | 预检 2 通过 1 失败；失败原因「非 PDF 文件（扩展名不是 .pdf）」+ 建议「请把文件转换为 PDF 后重新上传」 | **PASS** |
| G5-3 | >60 篇拦截 | 一次上传 61 个 PDF | HTTP 400「单次最多上传 60 篇文献，请拆分为多个任务」 | **PASS** |
| G5-4 | 进度分阶段推进 | 构造 active 任务（parsing done/extracting running），打开进度页 | 四阶段步骤：文献解析 done、证据抽取 now、缺口分析/候选选题待执行；进度 46%；「阶段完成度」；note「正在抽取证据（2/3 篇）…」 | **PASS** |
| G5-5 | 任务列表轮询 | 任务列表页观察 6.2s 网络请求 | `GET /api/tasks` 2 次（首载 + 5s 定时） | **PASS** |
| G5-UI_lt3 | 前端 <3 篇 toast | 选择 2 个 PDF 后点「上传并预检」 | toast「至少需要 3 篇文献（建议同主题 10 篇以上）」；S.files=2 | **PASS** |
| G5-UI_nonpdf | 前端非 PDF toast | 选择 N02+B3+txt | toast「『v05-notpdf.txt』不是 .pdf 文件，预检会失败」；S.files=3（仍交服务端逐文件判定） | **PASS** |
| G5-UI_gt60 | 前端 >60 篇 toast | 选择 61 个 PDF | toast「单任务最多 60 篇，已保留前 60 篇」；S.files=60 | **PASS** |
| G5-0 | 旧数据只读服务 | 默认 `mvp/data` 启动，禁清理（retention=9999） | health ok；retentionHours=9999 | **PASS** |
| G5-6 | 旧任务列表 | `GET /api/tasks` | 4 个任务；旧任务 `t_a42bae99…` status=ready、hasReport=true、38/47 篇 | **PASS** |
| G5-7 | 旧报告兼容 | `GET /report` | HTTP 200；摘要 3；矩阵 6 行；可靠缺口 10；选题 5；证据 296（v0.4 schema 无 author 字段，作者非空 0，锚点按设计回退文件名） | **PASS** |
| G5-8 | 旧任务 MD 导出 | `GET /export` | HTTP 200，83,702 字符；章节 5/5 | **PASS** |
| G5-9 | 旧任务 HTML 导出 | `GET /export/html` | HTTP 200，127,443 字节；7 节=7 | **PASS** |
| G5-10 | 旧任务 UI 7 页签 | headless Chrome 打开旧报告 | 7 页签；摘要 3；矩阵格 35；锚点 400；审计区 3,395 字符；低置信度 12 行；模式「（完整版）」；无页级横滚 | **PASS** |
| G5-11 | 只读证明 | 启动/浏览/导出前后对 `mvp/data` 任务与报告 JSON 做 SHA-256 | 哈希变化 0 个 | **PASS** |
| G5-12 | 旧任务控制台 | 同上 | consoleErrors=0、exceptions=0、logErrors=0 | **PASS** |

### 2. V1~V13 / REG / U1~U4 对照

| 验收项 | 主要用例 | 结果 |
| --- | --- | --- |
| V1 自动清理 | G4-V1_cleanup、G4-V1_periodic | PASS |
| V2 45min 硬超时（构造路径） | G4-V2_timeout_partial | PASS（构造 46min startedAt + 0.5min 配置；未真实等 45min） |
| V3 HTML 单文件离线 | G1-7、G1-V3_html_offline | PASS |
| V4 新手引导 | G3-V4_onboarding | PASS |
| V5 重复哈希去重 | G4-V5_duplicate_hash | PASS |
| V6 服务重启续跑（构造路径） | G4-V6_resume_no_repeat、G4-V6_missing_failed | PASS（未真实杀进程中断抽取） |
| V7 删除失败告警 | G4-V7_delete_locked_409、G4-V7_delete_retry | PASS |
| V8 追问时延 | G1-V8_followup_latency | PASS（单次 971ms；10 次采样 P95 未独立完成，见 §5） |
| V9 token/人民币预算 | G1_V9_token_cost、G1-UI_audit_token_cost | PASS |
| V10 摘要绑证据编号 | G1_V10_summary_numbers、G1-UI_summary_ref、G2_V10、G2-UI_summary_ref | PASS |
| V11 BM25 同义/拒答 | G2-6_bm25_synonym_hit、G2-5_bm25_unrelated_refusal | PASS |
| V12 独立作者字段 | G1_V12、G1-UI_7tabs、G1-6、G1-7、G2_V12、G2-UI_7tabs、G2-6（追问锚点作者） | PASS |
| V13 缺口级 ≥2 独立锚点 | G1_V13、G2_V13、G1-8（gapless 边界） | PASS（三份报告复算差异均 0） |
| REG 既有用例 | G5-1~G5-12 | PASS |
| U1 顶栏/唯一主按钮 | G3-U1、G3-U1_mobile | PASS |
| U2 任务分组/空状态 | G3-U2、G3-U2_empty | PASS |
| U3 六档布局/矩阵/追问栏 | G3-U3_1280/1180/1024/900/768/390、G3-U3_tabs_* | PASS |
| U4 终态进度色与文案 | G3-U4_gapless、G3-U4_ready、G3-U4_failed | PASS |

### 3. 真实 API 次数与构成

| 批次 | 次数 | 构成 / 用量 |
| --- | --- | --- |
| G1 端到端（`t_9005076b…`，N02+B3+N34，`MAX_DOC_CHARS=6000`） | **5** | 3 篇证据抽取 + 缺口矩阵 + 候选选题；`usage.calls=5`；chars=35,394；tokens 18,981（输入 15,295/输出 3,686）；预计 ¥0.0601；status=ready |
| G2 BM25 同义命中（run2 副本） | **1** | 「智能化技术会不会让制造业的工人岗位变少？」；971ms；refused=false；锚点 1（林欣）；任务累计 calls 8→9（增量 1） |
| 无关问题天气拒答 | 0 | 检索层拒答，calls 8→8 |
| 10 轮上限 / 预算耗尽 | 0 | 调用 API 前 400/429，calls 不变 |
| 其余（预检/报告/导出/UI/运维/旧数据） | 0 | 全部本地解析、GET、构造数据或浏览器 |
| **合计** | **6 / 6** | 红线上限 6，未超支；端到端仅 1 轮，未因 gapless 重跑（本轮实际 ready） |

### 4. FAIL 明细与测试脚本缺陷（如实记录）

- **产品用例最终 FAIL：0**。G0~G5 共 86 条检查全部 PASS（G0 5、G1 23、G2 14、G3 18、G4 10、G5 16）。
- 首跑过程中出现的 FAIL 均为 **Test 脚本自身缺陷**，已用零 API 方式修正/复核，未额外调用 DeepSeek，未重跑端到端。逐项如下：
  1. **V13 复算多带 `docIndex`**：`v05-test-api.mjs` 复算行锚点时构造的对象含 `docIndex`，而实现 `dedupeAnchors` 键为 `docName|page|quote`、`anchorOf()` 不含 `docIndex`，导致 `anchor_count` 偏大，误报 G2_V13/G1_V13/G1-8 三条 FAIL。用 `v05-test-v13-recheck.mjs` 按实现同口径复算三份已保存报告：差异均为 0，三条修正为 PASS（原值保留在 `facts.scriptDefectOriginalChecks`）。
  2. **API 脚本收尾 `console.log` 变量名笔误**：`apiTotal` 未定义（应为 `totalApi`），发生在全部检查与 API 计数之后；不影响测试结论。已修正脚本并在复核中补写现场字段。
  3. **浏览器脚本模板字符串转义**：evaluate 字符串中的 `\d` 被当作字符串转义吞成 `d`，作者格式正则失效，误报 G2-UI/G1-UI 两条；修正为 `\\d` 后用已保存 E2E 报告重建 G1 任务做零 API 定向复核（`v05-test-ui-recheck.mjs`）：G2 完整锚点 37/37、G1 完整锚点 43/43 均为「作者（年份） · p.X」（其余为摘要 `[n]` 导航按钮）。
  4. **列表轮询计数窗口**：首跑把首次 `GET /api/tasks` 排除在统计窗口外，误报 G5-5（1 次）；修正为从首载前开始计数，零 API 复核 6.2s 内 2 次（首载 + 5s 定时）。
  5. **运维脚本续跑/缺失任务 `startedAt` 误设 72s**：场景 `TASK_TIMEOUT_MIN=0.5`（30s），startedAt 72s 会在启动扫描时先被判超时，导致 V6 两条首跑 FAIL；修正为 now 附近后重跑运维脚本（0 API，10/10 PASS）。
  6. **V7 锁确认方法**：首跑用「Node 打开文件是否失败」判断锁，实测 PowerShell `FileShare.None` 下 Node 仍可打开（但 `rm` 返回 EPERM/EBUSY）；已用独立探针确认后改为以 marker 为锁生效证据并直接 DELETE，重跑得到 409/保留/解除后 200（0 API）。

### 5. 观察项与限制（供 Accept/用户判断，不计 FAIL）

- **O-V5-1（V2 构造路径）**：未真实等待 45 分钟，也未真实让流水线跑满；以「startedAt 46 分钟前 + TASK_TIMEOUT_MIN=0.5」验证启动判定 failed/partial 可读。任务书明确该真实长时场景不在本轮成本内。
- **O-V5-2（V6 构造路径）**：未真实杀进程中断抽取；以真实 ready 任务副本的 `topics` 阶段完成态验证续跑复用（calls 8→8、日志复用缺口矩阵/4 个选题），并构造目录缺失任务验证 failed 说明。Dev 已知限制同。
- **O-V5-3（V8 采样）**：本轮按任务书「1 个问题计时」口径，单次 API 追问 971ms；07 计划「10 次采样 P95」未由 Test 独立完成（红线约束，唯一 BM25 调用落在 run2 既有任务，未在 G1 重复）。Dev 5 个带 API 样本 max 1411ms/avg≈940ms 可作参考。
- **O-V5-4（V13 边界）**：端到端在 6000 字符下到 ready（2 可靠缺口），未落入 gapless；另用 run1 gapless 副本（1 可靠缺口）验证边界：reliable<2、mode=gapless、topics=0、证据不足提示、扩充建议均在；三份报告独立复算口径差异 0。E2E 证据 11 条较 Dev 10 条为模型输出波动，不影响口径。
- **O-V5-5（v0.4 旧数据 author）**：47 篇 v0.4 任务证据 author 非空 0（旧 schema 无 author 字段），v0.5 前端按设计回退文件名展示；V12 以 v0.5 新数据（G1 11/11、run2 10/10）为准。旧数据 7 页签/导出/矩阵/锚点均正常，REG 通过。
- **O-V5-6（预算构造值）**：G2-4 的「≈¥6.00」来自构造的 3,000,000 promptTokens 任务，用于验证 429 拦截，未产生真实费用；调用前被拦截（calls 8→8）。
- **O-V5-7（只读与清理）**：实现三文件 SHA-256 测试前后一致（见页首）；`mvp/data` 旧任务核验前后哈希 0 变化；E2E 任务与上传目录已删除；run2/run1 副本仅存在于 `tests/harness/artifacts/v05-data-main`。Key 全程未回显。
- **O-V5-8（进程）**：测试启动的 3161/3162/3163/3164 服务均已停止，netstat 无 LISTEN；headless Chrome 由 CDP 客户端结束。

### 6. 本轮结论（事实）与证据路径

- **G0 5/5 PASS；G1 23/23 PASS；G2 14/14 PASS；G3 18/18 PASS；G4 10/10 PASS；G5 16/16 PASS；合计 86/86 PASS，产品 FAIL 0。**
- 真实 API **6 次 / 红线 6**：端到端 pipeline 5 + BM25 同义 1；端到端仅 1 轮且到 ready，未重跑。
- 按三权分立纪律，Test 只报告事实与证据，**不判定通过、不签发验收结论**；以上交 Accept 对照 PRD/07 计划逐条判定，最终由用户终裁。

**本轮关键证据路径**

- `D:\claude code\论文写作\tests\harness\artifacts\v05-test-static.json`（G0 静态/台账/语义）
- `D:\claude code\论文写作\tests\harness\artifacts\v05-test-api.json`（G1 端到端/G2/G5 API；含 apiLog、usage、API 计数、V13 复算修正）
- `D:\claude code\论文写作\tests\harness\artifacts\v05-test-browser.json`（G1/G2/G3/G5 前端；37 条检查、截图索引、删除清理证据）
- `D:\claude code\论文写作\tests\harness\artifacts\v05-test-ops.json`（G4 V1/V2/V5/V6/V7 运维证据）
- `D:\claude code\论文写作\tests\harness\artifacts\v05-test-reg-old.json`（G5 v0.4 旧数据兼容与只读哈希证明）
- `D:\claude code\论文写作\tests\harness\artifacts\v05-g1-report.json` / `v05-g1-report.md` / `v05-g1-report.html`（端到端报告与两种导出原件）
- `D:\claude code\论文写作\tests\harness\artifacts\v05-reg-old.md`（47 篇旧任务 MD 导出）
- `D:\claude code\论文写作\tests\harness\artifacts\screens\`：`v05-guide-1280.png`、`v05-guide-reopen-1280.png`、`v05-dashboard-1280.png`、`v05-dashboard-390.png`、`v05-dashboard-empty-1280.png`、`v05-report-matrix-{1280,1180,1024,900,768,390}.png`、`v05-anchor-modal-1280.png`、`v05-g1-summary-ref-1280.png`、`v05-g1-export-modal-1280.png`、`v05-html-offline-1280.png`、`v05-progress-{gapless,ready,failed}-1280.png`、`v05-reg-old-1280.png`（19 张）
- `D:\claude code\论文写作\tests\harness\artifacts\logs\server-v05-test-api.log`、`server-v05-test-browser.log`、`server-v05-test-ops.log`、`server-v05-test-reg-old.log`、`server-v05-test-ui-recheck.log`（无 Key）
- `D:\claude code\论文写作\tests\harness\v05-test-lib.mjs`、`v05-test-static.mjs`、`v05-test-api.mjs`、`v05-test-v13-recheck.mjs`、`v05-test-browser.mjs`、`v05-test-ui-recheck.mjs`、`v05-test-ops.mjs`、`v05-test-reg-old.mjs`、`v05-lock-probe.mjs`（本轮测试资产；未改动实现代码）

---

# mvp-v0.6 零 API 复测记录（2026-12-01）

> 测试角色：Test（与 Dev 独立；未修改 mvp/ 实现、验收标准、PRD、开发计划、CHANGELOG、dialog、mvp/.env）。
> 测试对象：mvp-v0.6（D1：V13 行内口径修复 + 矩阵/低置信度清单同步；D2：隐私文案披露 DeepSeek 传输）。
> 依据：用户终裁口径（04-PRD v0.4 术语表、07-开发计划 v0.2）：可靠缺口 = 潜在缺口（该维度证据 <2 条或低置信）且子主题行内 ≥2 篇不同文献（按文件名/docName 判重）；撤销「缺口级 ≥2 条独立锚点」；低置信度清单排除已标 reliable 的单元格；gapless 阈值 = 可靠缺口 <2。
> 环境：Windows 10 / Git Bash / Node.js v24；headless Chrome 经 CDP 调用。
> 红线：真实 API 调用 **0 次**。未运行 pipeline、未上传、未建任务、未追问；浏览器会话仅发出本地 GET。
> 判定声明：Test 只报告 PASS/FAIL 事实，不判定通过、不签发验收结论；最终验收权归用户。

## 1. 静态交付事实

| 项 | 实测 |
| --- | --- |
| package.json version | `0.6.0` |
| pipeline.js 头注释 | `pipeline.js v0.4 · 2026-11-30` |
| index.html 头注释 | `index.html v0.6 · 2026-11-30` |
| server.js SHA-256 | `a734454c6c82854a71e01c0e1811f270d8675fb9aed2d7bcdf5b6dca266f01eb`（与 Dev 声明一致） |
| 直接依赖 | package.json 与 package-lock.json 根：仅 `express`、`multer`、`pdfjs-dist` |
| `node --check mvp/pipeline.js` | 退出码 0 |
| pipeline diff（v0.3→v0.4） | 5 个 hunk：1-8（头注释）、1232-1257（rowDocs/reliable）、1261-1269（gaps 字段）、1454-1461（低置信度同步规则）、2785-2791（矩阵说明文案） |
| index diff（v0.5→v0.6） | 7 个 hunk：2-8（头注释）、409-415（顶栏）、442-448（上传说明）、589-595（使用说明）、1068-1074（矩阵说明）、1090-1103（徽标/统计）、1162-1171（低置信度清单说明） |

## 2. 用例与结果（合计 80 条：PASS 80 / FAIL 0）

### 2.1 任务 A 静态契约（24/24 PASS）

| 编号 | 断言 | 实测输出摘要 | 结果 |
| --- | --- | --- | --- |
| A1-pkg-version | package.json version=0.6.0 | `0.6.0` | **PASS** |
| A1-pipeline-header | pipeline.js 头注释 v0.4 | 含 `pipeline.js v0.4 · 2026-11-30` | **PASS** |
| A1-index-header | index.html 头注释 v0.6 | 含 `index.html v0.6 · 2026-11-30` | **PASS** |
| A1-server-sha256 | server.js sha256=a734…f01eb | 实测一致 | **PASS** |
| A1-deps-package-json | 依赖仅 express/multer/pdfjs-dist | `[express, multer, pdfjs-dist]` | **PASS** |
| A1-deps-package-lock | package-lock 根依赖同上 | `[express, multer, pdfjs-dist]` | **PASS** |
| A1-node-check-pipeline | `node --check` 通过 | 退出码 0 | **PASS** |
| A2-pipeline-diff-scope | pipeline diff 仅在 V13/同步/文案区域 | 5 hunk 全部落在允许区 | **PASS** |
| A2-pipeline-no-new-import-route | 新增行无新 import/export/路由/prompt | 0 | **PASS** |
| A2-pipeline-old-union-rule-gone | 旧 `cell.anchors + rowAnchors` 规则不存在 | 未检出 | **PASS** |
| A2-index-diff-scope | index diff 仅在文案/徽标/隐私区域 | 7 hunk 全部落在允许区 | **PASS** |
| A2-index-no-new-script-fetch | 新增行无 `<script>`/fetch/XHR | 0 | **PASS** |
| A3-potential-gap-code | 潜在缺口=证据<2 或低置信 | `pipeline.js:1185` `isGap = count < 2 \|\| confidence === '低'`；1182-1184 置信度归一化 | **PASS** |
| A3-row-distinct-docs-by-docName | 行内不同文献按 docName 判重 | `pipeline.js:1236-1243` rowDocs Set，1240 行 `e.docName \|\| e.doc` | **PASS** |
| A3-reliable-equals-row-docs-2 | reliable = rowDocs.size >= 2 | `pipeline.js:1252` | **PASS** |
| A3-supporting-docs-uses-row-docs | supporting_docs=rowDocs.size | `pipeline.js:1254` | **PASS** |
| A3-cell-anchors-not-union | 锚点只取单元格自身，空则回退行上下文 | `pipeline.js:1249` `anchors = cell.anchors.length ? cell.anchors : rowAnchors` | **PASS** |
| A3-lowconf-excludes-reliable | 低置信度生成先排除 reliable 再判条件 | `pipeline.js:1458` `if (c.reliable) continue;` → 1459 低置信条件 | **PASS** |
| A3-gapless-threshold-2 | gapless 阈值 = 可靠缺口 <2 | `pipeline.js:1989` `if (gap.reliableGapCount < 2)` | **PASS** |
| A3-no-anchor-count-as-doc-count | supporting_docs 不再由锚点集合推导 | 旧 `allAnchors` 模式不存在 | **PASS** |
| A4-privacy-topbar | 顶栏披露 DeepSeek 传输 | index.html:412 含「分析时文献片段发送至 DeepSeek（国内）API」 | **PASS** |
| A4-privacy-upload | 上传页披露 | index.html:445 含「分析时文献片段会发送至 DeepSeek（国内）API」 | **PASS** |
| A4-privacy-guide | 使用说明披露 | index.html:592 含同类文案 | **PASS** |
| A4-privacy-three-places | 三处齐备 | 同类披露共 3 处 | **PASS** |

### 2.2 任务 B 独立 oracle 离线复算（40/40 PASS）

独立实现说明：自写 `tests/harness/v06-oracle.mjs`，未 import、未调用 `dev-v06-recheck.mjs` 的任何函数。输入为**原始已保存报告**：G1=`v05-g1-report.json`；Dev-run2/run1 由包装对象 `taskId` 解析到 `v05-data-main/tasks/<id>.json` 的 `report`（不是 Dev 的 `dev-v06-data` 重建副本）。证据数由 `evidence_ids ∩ report.evidence` 重新计算；行内不同文献按 `docName||doc` 去重；新口径低置信清单从矩阵复算后排除 reliable，未把存储的旧清单当判定输入。

**G1（源 sha256 前缀 d5ba035b；5 行矩阵 / 11 条证据）**

| 编号 | 断言 | 实测输出摘要 | 结果 |
| --- | --- | --- | --- |
| B-G1-input-matrix | 报告含完整矩阵 | 5 行、11 条证据 | **PASS** |
| B-G1-evidence-count-consistent | 存储证据数=复算证据数 | 不一致 0 | **PASS** |
| B-G1-ispotential-consistent | 存储 is_gap=潜在缺口条件 | 不一致 0 | **PASS** |
| B-G1-reliable-markers-match | 矩阵 stored reliable=oracle | 20 格不一致 0 | **PASS** |
| B-G1-reliable-gap-entries-match | gaps[] reliable 与复算一致 | 不一致 0；键集合一致 | **PASS** |
| B-G1-supporting-docs-row-docs | supporting_docs=行内不同 docName 数 | 不一致 0 | **PASS** |
| B-G1-reliable-count | 三处可靠缺口数一致 | oracle=2、report=2、gaps[]=2 | **PASS** |
| B-G1-expected-reliable-count | 期望可靠缺口=2 | 2 | **PASS** |
| B-G1-new-low-overlap-zero | 新口径清单∩可靠缺口=0 | 0；清单 2 条（机器人×数据、企业×情境） | **PASS** |
| B-G1-new-low-rule | 新口径清单无重复 | 2 条、无重复 | **PASS** |
| B-G1-stored-low-is-old-caliber | 存储清单=旧口径（仅作数据性质核验） | 一致；旧口径含可靠单元格 1 处，属旧数据不计 FAIL | **PASS** |
| B-G1-terminal-state | 终态与可靠缺口阈值一致 | oracle 2→期望 ready/full；实测 ready/full，topics=4 | **PASS** |

**Dev-run2（源 sha256 前缀 9cff589e；4 行矩阵 / 10 条证据；taskId t_429791d8…）**

| 编号 | 断言 | 实测输出摘要 | 结果 |
| --- | --- | --- | --- |
| B-Dev-run2-input-matrix | 报告含完整矩阵 | 4 行、10 条证据 | **PASS** |
| B-Dev-run2-evidence-count-consistent | 存储证据数=复算证据数 | 不一致 0 | **PASS** |
| B-Dev-run2-ispotential-consistent | 存储 is_gap=潜在缺口条件 | 不一致 0 | **PASS** |
| B-Dev-run2-reliable-markers-match | 矩阵 stored reliable=oracle | 16 格不一致 0 | **PASS** |
| B-Dev-run2-reliable-gap-entries-match | gaps[] reliable 与复算一致 | 不一致 0；键集合一致 | **PASS** |
| B-Dev-run2-supporting-docs-row-docs | supporting_docs=行内不同 docName 数 | 不一致 0 | **PASS** |
| B-Dev-run2-reliable-count | 三处可靠缺口数一致 | oracle=2、report=2、gaps[]=2 | **PASS** |
| B-Dev-run2-expected-reliable-count | 期望可靠缺口=2 | 2 | **PASS** |
| B-Dev-run2-new-low-overlap-zero | 新口径清单∩可靠缺口=0 | 0；清单 0 条（2 个潜在缺口均为可靠缺口） | **PASS** |
| B-Dev-run2-new-low-rule | 新口径清单无重复 | 0 条、无重复 | **PASS** |
| B-Dev-run2-stored-low-is-old-caliber | 存储清单=旧口径（仅作数据性质核验） | 一致；旧口径含可靠单元格 2 处，属旧数据不计 FAIL | **PASS** |
| B-Dev-run2-terminal-state | 终态与可靠缺口阈值一致 | oracle 2→期望 ready/full；实测 ready/full，topics=4 | **PASS** |

**Dev-run1（源 sha256 前缀 72183f58；5 行矩阵 / 10 条证据；taskId t_8646c42e…）**

| 编号 | 断言 | 实测输出摘要 | 结果 |
| --- | --- | --- | --- |
| B-Dev-run1-input-matrix | 报告含完整矩阵 | 5 行、10 条证据 | **PASS** |
| B-Dev-run1-evidence-count-consistent | 存储证据数=复算证据数 | 不一致 0 | **PASS** |
| B-Dev-run1-ispotential-consistent | 存储 is_gap=潜在缺口条件 | 不一致 0 | **PASS** |
| B-Dev-run1-reliable-markers-match | 矩阵 stored reliable=oracle | 20 格不一致 0 | **PASS** |
| B-Dev-run1-reliable-gap-entries-match | gaps[] reliable 与复算一致 | 不一致 0；键集合一致 | **PASS** |
| B-Dev-run1-supporting-docs-row-docs | supporting_docs=行内不同 docName 数 | 不一致 0 | **PASS** |
| B-Dev-run1-reliable-count | 三处可靠缺口数一致 | oracle=1、report=1、gaps[]=1 | **PASS** |
| B-Dev-run1-expected-reliable-count | 期望可靠缺口=1 | 1 | **PASS** |
| B-Dev-run1-new-low-overlap-zero | 新口径清单∩可靠缺口=0 | 0；清单 3 条（贸易渠道×情境、企业×方法、企业×情境） | **PASS** |
| B-Dev-run1-new-low-rule | 新口径清单无重复 | 3 条、无重复 | **PASS** |
| B-Dev-run1-stored-low-is-old-caliber | 存储清单=旧口径（仅作数据性质核验） | 一致；旧口径含可靠单元格 1 处，属旧数据不计 FAIL | **PASS** |
| B-Dev-run1-terminal-state | 终态与可靠缺口阈值一致 | oracle 1→期望 gapless/gapless；实测 gapless/gapless，topics=0，note 含「证据不足」 | **PASS** |

**汇总**

| 编号 | 断言 | 实测输出摘要 | 结果 |
| --- | --- | --- | --- |
| B-inputs-three-reports | 三份原始报告均可解析 | 3/3 含 gap.rows | **PASS** |
| B-expected-counts-2-2-1 | 可靠缺口=2/2/1 | G1/Dev-run2/Dev-run1 = 2/2/1 | **PASS** |
| B-all-new-low-overlap-zero | 三报告新清单∩可靠缺口均为 0 | true | **PASS** |
| B-run1-gapless-boundary | run1 可靠缺口 1<2→gapless | gapless | **PASS** |

### 2.3 任务 C 本地服务 + headless Chrome（16/16 PASS）

服务与浏览器事实：随机端口 `49335`（`127.0.0.1`），数据目录 `mvp/data`，测试期 `DATA_RETENTION_HOURS=9999`、`CLEANUP_INTERVAL_MIN=9999`；结束时服务与 Chrome 均已停止。页面网络记录：`/api/` 请求 7 条，全部 GET；非 GET 的 `/api/` 请求 0；外部网络请求 0。

| 编号 | 断言 | 实测输出摘要 | 结果 |
| --- | --- | --- | --- |
| C-health-200 | GET /api/health 200 | ok=true，retentionHours=9999（测试期禁清理） | **PASS** |
| C1-topbar-deepseek | 顶栏含 DeepSeek 传输披露 | 文案含「分析时文献片段发送至 DeepSeek（国内）API」 | **PASS** |
| C1-guide-deepseek | 使用说明含披露 | `.guide-foot` 含「文献片段会发送至 DeepSeek（国内）API…」 | **PASS** |
| C1-upload-deepseek | 上传页含披露 | `.note` 含「文献片段会发送至 DeepSeek（国内）API…」 | **PASS** |
| C2-old-report-render | mvp/data 既有任务报告可打开、无 JS 错误 | 旧任务 t_a42…：模式「（完整版）」，矩阵格 35，缺口条目 12，控制台 0 错误 | **PASS** |
| C3-matrix-desc-row-caliber | 矩阵说明=行内口径 | 含「该维度证据少于 2 条或低置信」「同一子主题行内至少有 2 篇独立文献支撑」「按文件名判重」「被标可靠缺口的单元格不再列入低置信度清单」 | **PASS** |
| C3-gap-badge-explanation | 潜在缺口徽标带口径说明 | 说明段含「行内 ≥2 篇独立文献支撑」「可靠缺口单元格不会重复出现在低置信度清单」；徽标 可靠=1/证据不足=5 | **PASS** |
| C3-matrix-gap-labels | 矩阵内可靠/潜在徽标可区分 | 可靠缺口=1、潜在缺口=5；统计行「可靠缺口：1 个 / 缺口单元格（含可靠）：6 个」 | **PASS** |
| C3-low-title-note | 低置信度清单标题注明已排除可靠缺口 | 标题「低置信度清单（需人工核对）」；说明「已排除可靠缺口单元格…」 | **PASS** |
| C4-console-zero | 控制台 0 错误 | consoleErrors=0、exceptions=0、logErrors=0 | **PASS** |
| C-no-task-write-network | 无任务写入/API 触发 | 非 GET 的 /api/ 请求=0；7 条均为 GET（tasks/report/followups） | **PASS** |
| C-no-external-network | 无外部网络请求 | 0（仅 127.0.0.1） | **PASS** |
| C-server-no-resume | 启动不续跑 active 任务 | 日志「启动扫描：没有需要续跑的 active 任务」；无 `[resume]` 任务行 | **PASS** |
| C-server-no-pipeline | 服务日志无 pipeline 阶段 | 未出现「证据抽取/缺口分析/候选选题」 | **PASS** |
| C-data-readonly | 浏览前后 mvp/data 只读 | tasks 哈希变化 0、reports 哈希变化 0（启动前后 SHA-256 对比） | **PASS** |
| C-main-error-zero | 无未捕获异常 | 无 | **PASS** |

## 3. FAIL 明细与复现

- **最终产品断言 FAIL：0**（A 24/24、B 40/40、C 16/16，合计 80/80 PASS）。
- 以下为 **Test 脚本自身缺陷**，不计产品 FAIL，已修正并复跑；如实记录：
  1. **首跑 C3-gap-badge-explanation 误报**：`v06-browser.mjs` 用「含 证据不足+可靠缺口」定位说明段，误取到矩阵说明（其中含「进入证据不足模式」），导致断言失败；页面实际徽标计数 可靠=1/证据不足=5 正常。修正为按「行内 ≥2 篇独立文献支撑 / 可靠缺口单元格不会重复出现在低置信度清单」定位后复跑 PASS。复现命令：`node tests/harness/v06-browser.mjs`；最终证据 `v06-browser.json`（16/16）。
  2. **静态脚本附加断言越界**：首版 `v06-static.mjs` 增加「server.js 与 versions/server_v0.2_1129.js 快照哈希一致」断言，实测不一致（server.js 最后修改 23:57 晚于快照 23:06），该断言超出本轮 A1/A2 判据（A1 以 Dev 声明的 `a734…f01eb` 哈希为准），已降级为观察项，不计 FAIL。最终证据 `v06-static.json`（24/24）。

## 4. 观察项（供 Accept/用户判断，不计 FAIL）

- **O-V6-1（旧报告存储清单为旧口径）**：三份原始报告的 `lowConfidence` 由 mvp-v0.5 旧逻辑生成，与可靠缺口交集分别为 G1 1、Dev-run2 2、Dev-run1 1；从矩阵复算的新口径清单分别为 2/0/3 条，交集均为 0。按任务书，存储旧清单不作为失败判据。
- **O-V6-2（Dev 重建副本未作为 oracle 输入）**：`tests/harness/artifacts/dev-v06-data/` 是 Dev 的 `dev-v06-ui.mjs` 调用 `rebuildReport()` 重建的副本（锚点被截断、lowConfidence 已重算），不是原始已保存报告。本 oracle 判定仅用原始报告；作为信息项交叉核对，重建副本的 lowConfidence（run2 0 条、run1 3 条）与终态（ready/gapless）与我的新口径复算一致。
- **O-V6-3（旧任务页面文案与旧数据并存）**：`mvp/data` 中旧任务打开报告页时，页面显示新文案「已排除可靠缺口单元格」，但旧存储清单仍含可靠缺口（t_864…：4 行中 1 行重叠；t_a42… 旧 v0.4 报告：12 行中 10 行与可靠缺口重叠）。任务 C2 明确旧数据清单勿判失败；该现象说明修复只作用于新生成报告，已有报告未迁移/未重算。是否需要迁移由用户/Accept 判断。
- **O-V6-4（package-lock 版本字段陈旧）**：`package-lock.json` 根 `version` 仍为 `0.2.0`（package.json 为 0.6.0）。任务 A1 只要求核对依赖，本项不影响 A1；作为版本台账观察项。
- **O-V6-5（server 快照链）**：`mvp/server.js` 与 `versions/server_v0.2_1129.js` 快照不同，且快照 mtime（2026-11-29 23:06）早于 server.js 最后修改（23:57）；本轮 A2 以 Dev 声明的 v0.6 交付哈希为准，历史快照链问题不计本轮 FAIL，建议主会话在台账说明。
- **O-V6-6（A2 diff 范围）**：pipeline 第 5 个 hunk（2785-2791）是 HTML 导出中的矩阵说明文案，与 V13 口径同步直接相关；index 的 7 个 hunk 均为头注释/隐私文案/矩阵说明/徽标/低置信度说明，未发现新功能、新依赖或无关重构。
- **O-V6-7（零 API 与只读）**：页面 7 条 API 请求全部 GET；无 POST/PUT/DELETE；外部网络 0；服务日志无续跑、无 pipeline 阶段；`mvp/data/tasks` 与 `reports` 启动前后 SHA-256 变化 0。未读取或回显 `mvp/.env`；日志与证据中 `sk-` 模式命中 0。
- **O-V6-8（截图已人工核对）**：guide/upload/report 矩阵/report 低置信度/旧报告 5 张截图内容与断言一致。

## 5. 结论（事实描述，不判定通过）

- 任务 A 静态契约 **24/24 PASS**；任务 B 独立 oracle **40/40 PASS**；任务 C 浏览器与服务 **16/16 PASS**；合计 **80/80 PASS，最终 FAIL 0**。
- 关键数字：三份原始已保存报告独立复算可靠缺口 **2/2/1**；新口径低置信度清单∩可靠缺口 **0/0/0**（清单条数 2/0/3）；Dev-run1 可靠缺口 1<2 → **gapless**，Dev-run2/G1 可靠缺口 2 → **ready/full**。矩阵单元格 stored reliable 与复算不一致 **0**（G1 20 格、run2 16 格、run1 20 格）；gaps[] supporting_docs 与行内不同 docName 数不一致 **0**。
- 代码口径映射：潜在缺口 `pipeline.js:1185`；行内 docName 判重 1236-1243；reliable=rowDocs.size>=2 1252；低置信度排除 reliable 1458；gapless<2 1989。三处隐私文案在 index.html:412/445/592。
- 真实 API 调用 **0 次**（红线 0；全轮预算 20/20 已用尽，本轮未追加）；未提交任务、未上传、未追问。
- 按三权分立纪律，以上仅为 Test 的事实与证据，**不判定通过、不签发验收结论**；请 Accept 对照 PRD/07 计划逐条判定，最终由用户终裁。

**本轮关键证据路径**

- 测试脚本：`D:\claude code\论文写作\tests\harness\v06-static.mjs`、`v06-oracle.mjs`、`v06-browser.mjs`
- 结果 JSON：`D:\claude code\论文写作\tests\harness\artifacts\v06-static.json`、`v06-oracle.json`、`v06-browser.json`
- diff 证据：`D:\claude code\论文写作\tests\harness\artifacts\v06-pipeline.diff`、`v06-index.diff`
- 服务日志：`D:\claude code\论文写作\tests\harness\artifacts\logs\server-v06-browser.log`（无 Key）
- 截图（5 张）：`D:\claude code\论文写作\tests\harness\artifacts\screens\v06-guide-privacy-1280.png`、`v06-upload-privacy-1280.png`、`v06-report-old-ta42-1280.png`、`v06-report-t864-matrix-1280.png`、`v06-report-t864-low-1280.png`
- 输入报告：`D:\claude code\论文写作\tests\harness\artifacts\v05-g1-report.json`、`D:\claude code\论文写作\tests\harness\artifacts\v05-data-main\tasks\t_429791d8-898c-4aed-95f1-2ab27d5ebe42.json`、`D:\claude code\论文写作\tests\harness\artifacts\v05-data-main\tasks\t_8646c42e-7eff-43b2-8554-6a3a1676f98c.json`
- 参考（仅取数据路径线索，未复用逻辑）：`D:\claude code\论文写作\tests\harness\dev-v06-recheck.mjs`
