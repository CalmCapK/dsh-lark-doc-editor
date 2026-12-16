/**
 * Lightweight model tool for the mirrored DocxXML files.
 *
 * Unlike the removed v1 apply tool, this tool does NOT touch Feishu and
 * does NOT require a second "please apply" turn: the quote gives the model the
 * mirror file path, the model edits it through this tool, and the edit lands
 * as a new draft version (source: 'model'). Pushing to Feishu stays a manual
 * action in the workbench.
 */
import { parseDocx } from '../src/shared/docx.js';
import { findDocByMirrorPath, readMirrorFile, writeMirrorFile } from './mirror.js';

export const DOC_TOOL_NAME = 'lark_doc';

function timeLabel(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function createDocToolDefinition({ store, syncMirrorNow, broadcast } = {}) {
  return {
    name: DOC_TOOL_NAME,
    description: [
      '读写飞书云文档的本地镜像文件（DocxXML，.xml）。引用头「只读引用：<绝对路径>」给出目标文件。',
      'action=read 读取当前 DocxXML；action=write 用完整 DocxXML 覆盖；action=edit 把文件中唯一的 oldString 替换为 newString。',
      'write / edit 只生成新的「模型草稿」版本，不会同步到飞书，由用户在「飞书文档管理器」里确认后手动点「同步到飞书」。',
      '文档真身是 DocxXML：请保留原有标签与结构（<title> <p> <h1> <table><tr><td> 等），不要改写成 Markdown；颜色、高亮块、图片等块请原样保留，只改需要改的文字。',
    ].join(' '),
    // Registry schema format (what defineTool would output): JSON Schema with
    // type/properties/required — tools.register does not do the authoring-DSL conversion.
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', description: 'read = 读取当前 DocxXML；write = 用完整 DocxXML 覆盖；edit = 把唯一的 oldString 替换为 newString', enum: ['read', 'write', 'edit'] },
        path: { type: 'string', description: '镜像文件的绝对路径（引用头「只读引用：<路径>」中的路径）' },
        content: { type: 'string', description: 'action=write 必填：完整的 DocxXML 内容' },
        oldString: { type: 'string', description: 'action=edit 必填：要被替换的原文片段（在文件中必须唯一）' },
        newString: { type: 'string', description: 'action=edit 必填：替换后的文本' },
      },
      required: ['action', 'path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          docId: { type: 'string' },
          title: { type: 'string' },
          path: { type: 'string' },
          versionId: { type: 'string' },
          content: { type: 'string' },
          message: { type: 'string' },
          error: { type: 'string' },
        },
        required: ['ok', 'action'],
      },
    },
    async execute(args = {}) {
      const action = String(args?.action || '');
      const found = findDocByMirrorPath(store, args?.path);
      if (!found) {
        return { ok: false, action, error: `找不到对应的镜像文档：${args?.path || '(空)'}。请使用引用头里给出的绝对路径。` };
      }
      const { node } = found;

      if (action === 'read') {
        const info = readMirrorFile(store, node);
        return { ok: true, action: 'read', docId: node.id, title: node.title, path: info.abs, content: info.content };
      }
      if (action !== 'write' && action !== 'edit') {
        return { ok: false, action, error: 'action 必须是 read / write / edit' };
      }

      let next;
      if (action === 'write') {
        if (typeof args.content !== 'string' || !args.content.trim()) {
          return { ok: false, action, error: 'action=write 需要非空的 content（完整 DocxXML）' };
        }
        next = args.content;
      } else {
        if (typeof args.oldString !== 'string' || !args.oldString) {
          return { ok: false, action, error: 'action=edit 需要非空的 oldString' };
        }
        if (typeof args.newString !== 'string') {
          return { ok: false, action, error: 'action=edit 需要 newString' };
        }
        const cur = readMirrorFile(store, node).content;
        const first = cur.indexOf(args.oldString);
        if (first < 0) return { ok: false, action, error: '文件中找不到 oldString，请先 action=read 查看当前内容' };
        if (cur.indexOf(args.oldString, first + args.oldString.length) >= 0) {
          return { ok: false, action, error: 'oldString 在文件中出现多次，请提供更长的唯一片段' };
        }
        next = cur.slice(0, first) + args.newString + cur.slice(first + args.oldString.length);
      }

      try { parseDocx(next); } catch (error) {
        return { ok: false, action, error: `不是合法的 DocxXML：${String(error?.message ?? error)}` };
      }

      const saved = store.appendVersion(node.id, {
        content: next,
        label: `模型草稿 · ${timeLabel()}`,
        source: 'model',
        note: '来自对话模型',
      });
      writeMirrorFile(store, node, next);
      try { syncMirrorNow?.(); } catch { /* ignore mirror side-effects */ }
      try { broadcast?.({ type: 'doc-updated', docId: node.id, versionId: saved.version.id, source: 'model' }); } catch { /* ignore */ }
      return {
        ok: true,
        action,
        docId: node.id,
        title: node.title,
        path: found.abs,
        versionId: saved.version.id,
        message: '已保存为草稿版本（尚未同步飞书）。请在「飞书文档管理器」里查看并手动点击「同步到飞书」。',
      };
    },
  };
}
