/**
 * Fake lark-cli used by host.test.mjs. Mimics `docs +fetch` and
 * `docs +update --command overwrite --doc-format xml` envelopes.
 */
import fs from 'node:fs';

const stateFile = process.env.FAKE_LARK_STATE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);

function out(value) {
  process.stdout.write(JSON.stringify(value, null, 2));
}
function save() {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
}
function flag(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
function fail(message, extra = {}) {
  out({ ok: false, identity: 'user', error: { type: 'api', subtype: 'fake', code: 9999, message, ...extra } });
}

if (args[0] === 'docs' && args[1] === '+create') {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const content = Buffer.concat(chunks).toString('utf8');
  if (state.authMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization', hint: 'run lark-cli auth login' } });
  } else {
    state.counter = (state.counter || 0) + 1;
    const token = `fake${String(state.counter).padStart(9, '0')}token`;
    const url = `https://fake.feishu.cn/docx/${token}`;
    state.docs[url] = { id: token, revision: 1, content };
    save();
    out({ ok: true, identity: 'user', data: { document: { document_id: token, revision_id: 1, url, new_blocks: [] }, result: 'success', warnings: [], tips: '' } });
  }
} else if (args[0] === 'docs' && args[1] === '+fetch') {
  if (state.authMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run lark-cli auth login' } });
  } else {
    const doc = state.docs[flag('--doc')];
    if (!doc) fail('Invalid document_id or document not found.');
    else out({ ok: true, identity: 'user', data: { document: { document_id: doc.id, revision_id: doc.revision, content: doc.content } } });
  }
} else if (args[0] === 'docs' && args[1] === '+update') {
  const url = flag('--doc');
  const doc = state.docs[url];
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const content = Buffer.concat(chunks).toString('utf8');
  if (!doc) fail('Invalid document_id or document not found.');
  else if (flag('--command') !== 'overwrite' || flag('--doc-format') !== 'xml') fail('fake only supports overwrite + xml');
  else {
    const base = flag('--revision-id');
    if (base !== undefined && String(base) !== String(doc.revision)) {
      fail(`revision mismatch: base ${base} remote ${doc.revision}`);
    } else {
      doc.revision += 1;
      doc.content = content;
      save();
      out({
        ok: true,
        identity: 'user',
        data: { document: { revision_id: doc.revision, new_blocks: [] }, result: 'success', updated_blocks_count: 1, warnings: [], tips: '' },
      });
    }
  }
} else {
  fail(`fake lark-cli: unsupported args ${args.join(' ')}`);
}
