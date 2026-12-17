import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSearchPayload,
  normalizeDriveListPayload,
  normalizeWikiSpacesPayload,
  normalizeWikiNodesPayload,
  mapLarkFailure,
} from '../lib/lark.js';

test('normalizeSearchPayload handles res_units/result_meta and strips highlights', () => {
  const payload = {
    ok: true,
    data: {
      total: 3,
      has_more: true,
      page_token: 'tok2',
      res_units: [
        {
          title_highlighted: '<h>方案</h>评审',
          summary_highlighted: '关于<hb>方案</hb>的摘要',
          entity_type: 'DOC',
          result_meta: { doc_types: 'DOCX', url: 'https://x.feishu.cn/docx/Abcdefgh1234', owner_name: '张三', update_time: 1766000000 },
        },
        {
          title: 'Wiki 条目',
          doc_type: 'WIKI',
          doc_token: 'wikcnToken1234',
          result_meta: { doc_types: 'WIKI', url: 'https://x.feishu.cn/wiki/wikcnToken1234', update_time: '2026-12-01T08:00:00Z' },
        },
        {
          title: '带 token 无链接',
          doc_type: 'DOCX',
          doc_token: 'OnlyTokenAbcd1234',
        },
        {
          title: '表格',
          doc_type: 'SHEET',
          url: 'https://x.feishu.cn/sheets/ShtToken1234',
        },
      ],
    },
  };
  const out = normalizeSearchPayload(payload);
  assert.equal(out.total, 3);
  assert.equal(out.hasMore, true);
  assert.equal(out.pageToken, 'tok2');
  const [doc, wiki, tokOnly, sheet] = out.items;
  assert.equal(doc.title, '方案评审');
  assert.equal(doc.summary, '关于方案的摘要');
  assert.equal(doc.kind, 'docx');
  assert.equal(doc.selectable, true);
  assert.equal(doc.url, 'https://x.feishu.cn/docx/Abcdefgh1234');
  assert.equal(doc.owner, '张三');
  assert.equal(doc.updatedAt, new Date(1766000000 * 1000).toISOString());
  assert.equal(wiki.kind, 'wiki');
  assert.equal(wiki.token, 'wikcnToken1234');
  assert.equal(wiki.selectable, true);
  assert.equal(wiki.updatedAt, '2026-12-01T08:00:00.000Z');
  assert.equal(tokOnly.url, 'https://feishu.cn/docx/OnlyTokenAbcd1234');
  assert.equal(tokOnly.selectable, true);
  assert.equal(sheet.selectable, true);
  assert.equal(sheet.reason, '');
});

test('normalizeSearchPayload accepts top-level results and cli doc_type fields', () => {
  const out = normalizeSearchPayload({
    results: [
      { title: '文档 A', doc_type: 'DOCX', url: 'https://x.feishu.cn/docx/DocA12345678', owner_id: 'ou_1' },
    ],
    has_more: false,
    page_token: '',
  });
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].selectable, true);
  assert.equal(out.items[0].owner, 'ou_1');
});

test('normalizeDriveListPayload maps folders, docx, unsupported and timestamps', () => {
  const out = normalizeDriveListPayload({
    ok: true,
    data: {
      files: [
        { type: 'folder', token: 'fld123456', name: '目录', url: 'https://x.feishu.cn/drive/folder/fld123456' },
        { type: 'docx', token: 'docxToken1234', name: '文档', url: 'https://x.feishu.cn/docx/docxToken1234', modified_time: 1766000000 },
        { type: 'docx', token: 'docxNoUrl1234', name: '无链接' },
        { type: 'sheet', token: 'sht123456', name: '表格' },
        { type: 'shortcut', token: 'sct123456', name: '快捷方式' },
      ],
      has_more: true,
      next_page_token: 'next1',
    },
  }, 'fldParent');
  const [folder, doc, noUrl, sheet, shortcut] = out.items;
  assert.equal(folder.kind, 'folder');
  assert.equal(folder.expandable, true);
  assert.equal(folder.selectable, false);
  assert.equal(doc.kind, 'docx');
  assert.equal(doc.selectable, true);
  assert.equal(doc.parentToken, 'fldParent');
  assert.equal(doc.updatedAt, new Date(1766000000 * 1000).toISOString());
  assert.equal(noUrl.url, 'https://feishu.cn/docx/docxNoUrl1234');
  assert.equal(noUrl.selectable, true);
  assert.equal(sheet.selectable, true);
  assert.equal(sheet.url, 'https://feishu.cn/sheets/sht123456');
  assert.equal(shortcut.kind, 'shortcut');
  assert.equal(shortcut.selectable, false);
  assert.equal(out.hasMore, true);
  assert.equal(out.pageToken, 'next1');
});

test('normalizeWikiSpacesPayload adds personal library for user identity only', () => {
  const payload = { ok: true, data: { spaces: [{ space_id: '7001', name: '产品空间', description: 'desc' }] } };
  const user = normalizeWikiSpacesPayload(payload, { identity: 'user' });
  assert.equal(user.items.length, 2);
  assert.equal(user.items[0].spaceId, 'my_library');
  assert.equal(user.items[0].personal, true);
  assert.equal(user.items[1].title, '产品空间');
  const bot = normalizeWikiSpacesPayload(payload, { identity: 'bot' });
  assert.equal(bot.items.length, 1);
  assert.equal(bot.items[0].spaceId, '7001');
});

test('normalizeWikiNodesPayload maps obj_type and child folders', () => {
  const out = normalizeWikiNodesPayload({
    ok: true,
    data: {
      nodes: [
        { node_token: 'wikA123456', obj_token: 'doxA', obj_type: 8, title: '子节点', has_child: true, space_id: '7001' },
        { node_token: 'wikB123456', obj_token: 'shtB', obj_type: 'sheet', title: '表', has_child: false },
        { node_token: 'wikC123456', obj_token: 'doxC', obj_type: 'docx', title: '叶子', has_child: false },
      ],
      has_more: false,
      page_token: '',
    },
  }, '7001');
  const [parent, sheet, leaf] = out.items;
  assert.equal(parent.kind, 'docx');
  assert.equal(parent.selectable, true);
  assert.equal(parent.expandable, true);
  assert.equal(parent.hasChild, true);
  assert.equal(parent.url, 'https://feishu.cn/wiki/wikA123456');
  assert.equal(parent.spaceId, '7001');
  assert.equal(sheet.kind, 'sheet');
  assert.equal(sheet.selectable, true);
  assert.equal(sheet.expandable, false);
  assert.equal(leaf.selectable, true);
  assert.equal(leaf.expandable, false);
});

test('mapLarkFailure maps scope errors to SCOPE_REQUIRED with hint', () => {
  const err = mapLarkFailure({
    ok: false,
    error: {
      type: 'authorization',
      subtype: 'app_scope_not_applied',
      code: 99991672,
      message: 'access denied: app has not applied for the required scope(s): search:docs:read',
      hint: 'apply at developer console',
    },
  }, 'fallback');
  assert.equal(err.code, 'SCOPE_REQUIRED');
  assert.match(err.message, /缺少所需权限/);
  assert.equal(err.hint, 'apply at developer console');
});

test('mapLarkFailure maps missing user token to AUTH_REQUIRED', () => {
  const err = mapLarkFailure({
    ok: false,
    error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_x)', hint: 'run lark-cli auth login' },
  }, 'fallback');
  assert.equal(err.code, 'AUTH_REQUIRED');
  assert.match(err.hint, /lark-cli auth login/);
});
