# dsh-lark-doc-editor

飞书云文档工作台插件，用于 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)：把飞书云文档（docx / wiki）与飞书电子表格（sheet）做成目录化管理的所见即所得工作台，支持草稿版本、把文档交给 DSH 对话里的模型改写、手动同步回飞书。

支持 **Windows / macOS / Linux** 上的 DSH Desktop / Web。

## 功能

- **文档库**：目录树管理飞书文档链接；可按目录树移动、改名、级联删除；「＋文档」一个入口搞定全部来源——**从飞书选择已有文档**（关键词搜索 + 云空间/知识库目录浏览，多选加入并自动拉取正文生成草稿与镜像）、粘贴链接，或在弹窗里**新建飞书文档**（不再单独设「＋飞书文档」按钮）。
- **所见即所得编辑**：基于 TipTap / ProseMirror，数据与飞书 DocxXML 一一对应；支持标题、加粗/斜体/下划线/删除线、文字颜色与背景色、列表、待办、引用、代码块、链接、表格、高亮块（callout）；未知飞书块原样保留并在同步时写回。
- **表格**：行列增删（上/下插行、左/右插列、删当前行/列、弹窗按数量插入、整体调整尺寸）；修复了单元格内文字选区与整表全选问题。
- **电子表格（sheet / wiki 挂表）**：采用 **CSV 镜像**方案——每张子表镜像为本地 `.sheets/<子表名>.csv`，外部编辑器或模型改 CSV 后自动实时刷新只读网格预览并生成一份草稿版本（改前版本保留在版本链）；支持鼠标拖选区域，把选区内容以 Markdown 表格格式**引用**进 DSH 对话（首行标注 `Sheet!B2:C3`）；不会自动写回飞书，确认后手动点「同步到飞书」按单元格差异写回，并带 revision 乐观锁保护。
- **草稿与版本**：手动保存草稿、多版本切换/删除/清理；切换文档和关闭时未保存拦截；整篇覆盖同步飞书并带 revision 冲突保护。
- **浮层工作台**：主区保留 DSH 原生 AI 对话；文档抽屉与编辑/渲染区可调宽，抽屉支持一键折叠。
- **原生引用 + 镜像**：`@飞书文档` 或选中文字「＋引用」把结构化 Markdown 插入 DSH 输入框；每篇文档会在本地镜像目录生成 `标题-id.xml`（内容就是 DocxXML 真身），电子表格则镜像为 `标题-id.sheets/<子表名>.csv`。
- **远端加载 vs 本地重载**：底部与版本页的「**从飞书加载**」拉取飞书远端内容（若本地有未保存修改 / 未同步表格改动，先弹窗确认覆盖）；顶栏「↻ 刷新」只重载本地最新草稿，二者互不冲突。
- **模型改稿（仅草稿）**：注册轻量工具 `lark_doc`（`read` / `write` / `edit`），模型直接改本地镜像文件后只生成「模型草稿」版本，**不会碰飞书**；你在面板确认后手动点「同步到飞书」。编辑器会实时载入模型草稿，若本地有未保存修改则弹窗二选一。

详细说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 依赖

| 依赖 | 说明 |
|---|---|
| Node.js | ≥ 20 |
| DeepSeek Harness | 支持插件系统的 DSH 版本（Desktop / Web） |
| [lark-cli](https://github.com/larksuite/cli) | 官方飞书 CLI，负责实际的读/写/搜索/浏览文档与表格。安装后需登录一次：`lark-cli auth login`（从飞书选择已有文档还需搜索、云空间与知识库只读 scope，表格读写需 sheets scope） |

> `lark-cli` 不在 `PATH` 时，可设置环境变量 `DSH_LARK_CLI=/绝对路径/lark-cli`（Windows 下为 `lark-cli.exe` / `lark-cli.cmd`）。插件也会探测常见的 npm / pnpm / Homebrew 安装目录。

## 安装

### 方式一：DSH 插件管理器（推荐）

在 DSH 的插件管理器中添加本仓库：

```text
github:CalmCapK/dsh-lark-doc-editor
```

或命令行（将 `desktop` 换成你的 profile 名）：

```sh
dsh plugin --profile desktop add github:CalmCapK/dsh-lark-doc-editor
```

### 方式二：下载发布包

在 [Releases](https://github.com/CalmCapK/dsh-lark-doc-editor/releases) 下载 `dsh-lark-doc-editor-2.0.0.tgz`，解压后按下面「方式三」或插件管理器从本地目录安装。

### 方式三：本地克隆后链接

```sh
git clone https://github.com/CalmCapK/dsh-lark-doc-editor.git
cd dsh-lark-doc-editor
npm ci
npm run build          # 仓库已带预构建的 lib/client.js，通常不需要重新执行

dsh plugin --profile desktop add link:/绝对路径/dsh-lark-doc-editor
```

### 方式四：手动挂到 DSH profile

1. 把本仓库放到任意目录（下称 `<plugin-dir>`）。
2. 在 DSH profile（默认 `~/.dsh/profiles/desktop`）的 `package.json` 中：
   - `dependencies` 加上 `"dsh-lark-doc-editor": "link:<plugin-dir>"`
   - `dsh.profile.bundles` 数组末尾加上 `"dsh-lark-doc-editor"`
3. 在 `node_modules` 下建立名为 `dsh-lark-doc-editor`、指向 `<plugin-dir>` 的链接（Windows 用 Junction；macOS/Linux 用 `ln -s`）。
4. 完全重启 DSH。

安装后重启 DSH，在侧栏点 **飞书文档管理器**（或右侧栏同名标签）打开工作台。

## 首次使用

1. 确保 `lark-cli` 已登录且具备搜索/云空间/知识库/表格 scope：`lark-cli auth login`，`lark-cli auth status` 显示用户身份已登录（也可直接在工作台弹出的授权引导里完成，插件会申请 `docs,drive,wiki,sheets`）。
2. 打开「飞书文档管理器」→ 点「＋文档」：可从飞书搜索或浏览选择已有文档 / 电子表格（自动拉取正文），也可粘贴链接，或切到「新建飞书文档」新建空白文档。
3. 直接编辑或保存草稿；电子表格在本地网格里只读预览（可拖选区域引用），改 CSV 镜像会实时刷新并生成草稿版本；点「同步到飞书」才会写回飞书。
4. 交给模型改稿：在 DSH 对话输入框打 `@飞书文档` 选文档，或在编辑区选文字点「＋引用」，然后让模型调用 `lark_doc` 修改。模型改动只生成本地「模型草稿」，确认后手动同步。

## 数据存放

默认数据目录：

- Windows: `%USERPROFILE%\.dsh\data\dsh-lark-doc-editor`
- macOS / Linux: `~/.dsh/data/dsh-lark-doc-editor`

包含 `library.json`（目录树与设置）、`docs/<id>.json`（版本历史）、`mirror/`（DocxXML 镜像与 `.sheets/` CSV 镜像目录）。可用环境变量 `DSH_LARK_DOC_EDITOR_DATA` 或插件配置 `dataDir` 覆盖；镜像根目录可在面板「镜像设置」中单独指定。

## 开发

```sh
npm install
npm test               # node:test，不依赖真实的 lark-cli
npm run build          # 打包 src/client/index.jsx -> lib/client.js（esbuild-wasm）
```

目录结构：

```text
src/client/            DSH 客户端模块（React + TipTap）
src/shared/            DocxXML / Markdown / 表格 / sheet 快照与 CSV 纯函数
lib/                   Host 端（index.js, store.js, lark.js, mirror.js, tool.js）与构建产物 client.js
scripts/build.mjs      客户端打包脚本
test/                  node:test 单元测试（含 fake lark-cli）
docs/DETAIL.md         完整使用说明
```

## License

[MIT](LICENSE)
