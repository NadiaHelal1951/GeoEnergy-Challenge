// API tests. They start the real server on a throwaway database and uploads folder
// (your server/data.db is never touched), send real requests, and check the answers.
//
// Run with:  npm test
//
// The tests run in order and build on each other, like a story of the app being used:
// ahmed and sara upload, mona approves and rejects, ahmed resubmits, and so on.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..');
const SAMPLE_FILES = path.join(SERVER_DIR, '..', 'sample-files');
const PORT = 4100; // a different port, so the tests can run while the app is running on 4000
const BASE = `http://localhost:${PORT}/api`;

let server;
let tempDir;
let uploadDir;
const tokens = {}; // login tokens: tokens.ahmed, tokens.sara, tokens.mona

// ---------- helpers ----------

// Sends a request and returns { status, body }. Pass `token` to send it as that user.
async function request(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  if (form) body = form;

  const res = await fetch(BASE + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

const get = (url, token) => request('GET', url, { token });
const post = (url, token, json) => request('POST', url, { token, json });
const login = (username, password) => request('POST', '/auth/login', { json: { username, password } });

// Builds the multipart form that an upload or resubmit sends. Fields left out are not sent.
function makeForm({ title, department, doc_type, note, file, type = 'application/pdf' }) {
  const form = new FormData();
  if (title !== undefined) form.append('title', title);
  if (department !== undefined) form.append('department', department);
  if (doc_type !== undefined) form.append('doc_type', doc_type);
  if (note !== undefined) form.append('note', note);
  if (file) form.append('file', new Blob([fs.readFileSync(file)], { type }), path.basename(file));
  return form;
}

const upload = (token, fields) => request('POST', '/documents', { token, form: makeForm(fields) });
const resubmit = (id, token, fields) =>
  request('POST', `/documents/${id}/resubmit`, { token, form: makeForm(fields) });

const sample = (name) => path.join(SAMPLE_FILES, name);
const filesOnDisk = () => fs.readdirSync(uploadDir).length;
const idsOf = (res) => res.body.documents.map((d) => d.id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A valid upload by ahmed; tests change one field at a time to check each rule.
const validUpload = {
  title: 'Block A Geology',
  department: 'Exploration',
  doc_type: 'Geological Report',
  file: sample('Geological_Report_Block_A.pdf'),
};

// ---------- start and stop the server ----------

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'geoenergy-test-'));
  uploadDir = path.join(tempDir, 'uploads');

  server = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), DB_PATH: path.join(tempDir, 'test.db'), UPLOAD_DIR: uploadDir },
    stdio: 'ignore',
  });

  // Wait until the server answers (up to 10 seconds).
  let started = false;
  for (let i = 0; i < 50 && !started; i++) {
    try {
      await fetch(`${BASE}/options`);
      started = true;
    } catch {
      await wait(200);
    }
  }
  if (!started) throw new Error('The test server did not start');

  for (const name of ['ahmed', 'sara', 'mona']) {
    tokens[name] = (await login(name, `${name}123`)).body.token;
  }
});

after(async () => {
  await new Promise((resolve) => {
    server.on('exit', resolve);
    server.kill();
  });
  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ---------- the tests ----------

describe('Login', () => {
  test('a wrong password is refused', async () => {
    const res = await login('mona', 'wrong');
    assert.equal(res.status, 401);
    assert.match(res.body.error, /Invalid username or password/);
  });

  test('a correct password returns a token and the user, without the password hash', async () => {
    const res = await login('mona', 'mona123');
    assert.equal(res.status, 200);
    assert.ok(res.body.token);
    assert.equal(res.body.user.role, 'Manager');
    assert.equal(res.body.user.password_hash, undefined);
  });

  test('a request without a token is refused', async () => {
    const res = await get('/documents');
    assert.equal(res.status, 401);
    assert.match(res.body.error, /Not logged in/);
  });

  test('a fake token is refused', async () => {
    const res = await get('/documents', 'not-a-real-token');
    assert.equal(res.status, 401);
    assert.match(res.body.error, /Session expired/);
  });
});

describe('Upload', () => {
  test('ahmed uploads a document, which starts as Pending Approval', async () => {
    const res = await upload(tokens.ahmed, validUpload);
    assert.equal(res.status, 201);
    assert.equal(res.body.document.id, 1);
    assert.equal(res.body.document.status, 'Pending Approval');
  });

  test('ahmed uploads a second document', async () => {
    const res = await upload(tokens.ahmed, {
      title: 'Line 12 Seismic',
      department: 'Exploration',
      doc_type: 'Seismic Interpretation',
      file: sample('Seismic_Interpretation_Line_12.pdf'),
    });
    assert.equal(res.body.document.id, 2);
  });

  test('sara uploads a document', async () => {
    const res = await upload(tokens.sara, {
      title: 'October Production',
      department: 'Production',
      doc_type: 'Monthly Production Report',
      file: sample('Monthly_Production_Report_Oct.pdf'),
    });
    assert.equal(res.body.document.id, 3);
  });

  test('a Manager cannot upload (403)', async () => {
    const res = await upload(tokens.mona, validUpload);
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Only the Engineer role/);
  });

  test('a missing title is refused', async () => {
    const res = await upload(tokens.ahmed, { ...validUpload, title: undefined });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Title is required/);
  });

  test('a title of only spaces is refused', async () => {
    const res = await upload(tokens.ahmed, { ...validUpload, title: '   ' });
    assert.match(res.body.error, /Title is required/);
  });

  test('an unknown department is refused', async () => {
    const res = await upload(tokens.ahmed, { ...validUpload, department: 'Nowhere' });
    assert.match(res.body.error, /valid department/);
  });

  test('an unknown document type is refused', async () => {
    const res = await upload(tokens.ahmed, { ...validUpload, doc_type: 'Recipe' });
    assert.match(res.body.error, /valid document type/);
  });

  test('an upload without a file is refused', async () => {
    const res = await upload(tokens.ahmed, { ...validUpload, file: undefined });
    assert.match(res.body.error, /choose a file/);
  });

  test('a text file is refused (only PDF or images)', async () => {
    const res = await upload(tokens.ahmed, {
      ...validUpload,
      file: path.join(SERVER_DIR, '..', 'README.md'),
      type: 'text/plain',
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Only PDF or image/);
  });

  test('refused uploads leave no files behind in the uploads folder', () => {
    assert.equal(filesOnDisk(), 3);
  });
});

describe('List, search and filters', () => {
  test('an Engineer only sees their own documents', async () => {
    assert.deepEqual(idsOf(await get('/documents', tokens.ahmed)).sort(), [1, 2]);
  });

  test('a Manager sees all documents', async () => {
    assert.equal(idsOf(await get('/documents', tokens.mona)).length, 3);
  });

  test('search finds documents by title', async () => {
    assert.deepEqual(idsOf(await get('/documents?search=line', tokens.mona)), [2]);
  });

  test('filter by department', async () => {
    assert.deepEqual(idsOf(await get('/documents?department=Production', tokens.mona)), [3]);
  });
});

describe('Approve and reject', () => {
  test('an Engineer cannot approve (403)', async () => {
    const res = await post('/documents/1/approve', tokens.ahmed);
    assert.equal(res.status, 403);
    assert.match(res.body.error, /Only the Manager role/);
  });

  test('an Engineer cannot reject (403)', async () => {
    const res = await post('/documents/1/reject', tokens.ahmed, { comment: 'x' });
    assert.equal(res.status, 403);
  });

  test('approving a document that does not exist is 404', async () => {
    assert.equal((await post('/documents/99/approve', tokens.mona)).status, 404);
  });

  test('rejecting a document that does not exist is 404', async () => {
    assert.equal((await post('/documents/99/reject', tokens.mona, { comment: 'x' })).status, 404);
  });

  test('mona approves document 1', async () => {
    const res = await post('/documents/1/approve', tokens.mona);
    assert.equal(res.status, 200);
    assert.equal(res.body.document.status, 'Approved');
  });

  test('an approved document cannot be approved again (409)', async () => {
    const res = await post('/documents/1/approve', tokens.mona);
    assert.equal(res.status, 409);
    assert.match(res.body.error, /already approved/);
  });

  test('an approved document cannot be rejected (409)', async () => {
    const res = await post('/documents/1/reject', tokens.mona, { comment: 'x' });
    assert.equal(res.status, 409);
  });

  test('rejecting with only spaces as the comment is refused', async () => {
    const res = await post('/documents/2/reject', tokens.mona, { comment: '   ' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /comment is required/);
  });

  test('mona rejects document 2 with a comment', async () => {
    const res = await post('/documents/2/reject', tokens.mona, { comment: 'Add CDP range' });
    assert.equal(res.body.document.status, 'Rejected');
    assert.equal(res.body.document.manager_comment, 'Add CDP range');
  });

  test('filter by status', async () => {
    assert.deepEqual(idsOf(await get('/documents?status=Rejected', tokens.mona)), [2]);
  });
});

describe('Status counts', () => {
  test('a Manager counts all documents', async () => {
    const res = await get('/documents/status-counts', tokens.mona);
    assert.deepEqual(res.body.statusCounts, { 'Pending Approval': 1, Approved: 1, Rejected: 1 });
  });

  test('an Engineer counts only their own documents', async () => {
    const res = await get('/documents/status-counts', tokens.sara);
    assert.deepEqual(res.body.statusCounts, { 'Pending Approval': 1, Approved: 0, Rejected: 0 });
  });
});

describe('Files and history are private', () => {
  test("sara cannot open ahmed's file (404)", async () => {
    assert.equal((await get('/documents/1/file', tokens.sara)).status, 404);
  });

  test('ahmed can open his own file', async () => {
    assert.equal((await get('/documents/1/file', tokens.ahmed)).status, 200);
  });

  test("a Manager can open anyone's file", async () => {
    assert.equal((await get('/documents/3/file', tokens.mona)).status, 200);
  });

  test("sara cannot see ahmed's history (404)", async () => {
    assert.equal((await get('/documents/1/history', tokens.sara)).status, 404);
  });
});

describe('Resubmit', () => {
  const correctedFile = { file: sample('Well_Log_TW-1.pdf') };

  test('a pending document cannot be resubmitted (409)', async () => {
    const res = await resubmit(3, tokens.sara, correctedFile);
    assert.equal(res.status, 409);
    assert.match(res.body.error, /Only rejected/);
  });

  test("sara cannot resubmit ahmed's document (404)", async () => {
    assert.equal((await resubmit(2, tokens.sara, correctedFile)).status, 404);
  });

  test('a Manager cannot resubmit (403)', async () => {
    assert.equal((await resubmit(2, tokens.mona, correctedFile)).status, 403);
  });

  test('resubmitting without a file is refused', async () => {
    const res = await resubmit(2, tokens.ahmed, { note: 'x' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /corrected file/);
  });

  test('refused resubmits leave no files behind', () => {
    assert.equal(filesOnDisk(), 3);
  });

  test('ahmed resubmits document 2: back to Pending, rejection comment cleared', async () => {
    const res = await resubmit(2, tokens.ahmed, {
      file: sample('Drilling_Program_TW-2.pdf'),
      note: 'Added CDP range',
    });
    assert.equal(res.body.document.status, 'Pending Approval');
    assert.equal(res.body.document.manager_comment, null);
    assert.equal(res.body.document.file_name, 'Drilling_Program_TW-2.pdf');
  });

  test('the old file is replaced, not kept', async () => {
    await wait(200); // the old file is deleted in the background
    assert.equal(filesOnDisk(), 3);
  });

  test('mona approves the resubmitted document', async () => {
    const res = await post('/documents/2/approve', tokens.mona);
    assert.equal(res.body.document.status, 'Approved');
  });

  test('the history records every step, with the comments', async () => {
    const res = await get('/documents/2/history', tokens.ahmed);
    const steps = res.body.history.map((h) => (h.comment ? `${h.action}: ${h.comment}` : h.action));
    assert.deepEqual(steps, [
      'Submitted',
      'Rejected: Add CDP range',
      'Resubmitted: Added CDP range',
      'Approved',
    ]);
  });
});

describe('Other', () => {
  test('an unknown API address is 404', async () => {
    const res = await get('/nothing', tokens.ahmed);
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'Not found');
  });
});
