import assert from 'node:assert/strict';
import test from 'node:test';
import { createCmsStore, editorPdfFileName } from '../backend/cms-store.mjs';

const actor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

test('Neue Beiträge und Ausgaben speichern ihren Titel beim Anlegen und Veröffentlichen im Audit', async () => {
  const statements = [];
  let nextIssue = 94;
  const connection = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.startsWith('INSERT INTO updates')) return { insertId: 7 };
      if (sql.startsWith('INSERT INTO issues')) return { insertId: 8 };
      if (sql.startsWith('SELECT status, title FROM updates')) return [{ status: 'draft', title: 'Beitrag bei Veröffentlichung' }];
      if (sql.startsWith('SELECT status, title FROM issues')) return [{ status: 'draft', title: 'Ausgabe bei Veröffentlichung' }];
      if (sql.startsWith('SELECT next_number AS nextNumber')) return [{ nextNumber: nextIssue++ }];
      if (sql.startsWith('SELECT number FROM issues')) return nextIssue === 95 ? [{ number: 93 }] : [{ number: 93 }, { number: 94 }];
      if (sql.startsWith('SELECT')) return [];
      return { affectedRows: 1 };
    },
  };
  const store = createCmsStore({ async getConnection() { return connection; } });
  assert.equal(await store.createDraft(actor, 'Neuer Beitrag', 'Text'), 7);
  assert.equal(await store.publishUpdate(actor, 7), true);
  assert.equal(await store.createIssueDraft(actor, 'Neuer Ausgabenentwurf', 'Grußwort', '', '', []), 8);
  assert.equal(await store.publishIssue(actor, 8), 94);
  assert.equal(await store.createAndPublishIssue(actor, 'Direkt veröffentlichte Ausgabe', 'Grußwort', '', '', []), 95);
  const auditRows = statements.filter(({ sql }) => sql.startsWith('INSERT INTO audit_events')).map(({ params }) => params);
  assert.deepEqual(auditRows.map((params) => [params[1], params[3], params[4]]), [
    ['update.create', '7', 'Neuer Beitrag'],
    ['update.publish', '7', 'Beitrag bei Veröffentlichung'],
    ['issue.create', '8', 'Neuer Ausgabenentwurf'],
    ['issue.publish', '94', 'Ausgabe bei Veröffentlichung'],
    ['issue.publish', '95', 'Direkt veröffentlichte Ausgabe'],
  ]);
});

test('Eine freie 93 wird auch bei alter Sequenz 96 vor belegten 94 und 95 vergeben', async () => {
  const statements = [];
  const connection = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.startsWith('SELECT next_number AS nextNumber')) return [{ nextNumber: 96 }];
      if (sql.startsWith('SELECT number FROM issues')) return [{ number: 94 }, { number: 95 }];
      if (sql.startsWith('INSERT INTO issues')) return { insertId: 12 };
      return { affectedRows: 1 };
    },
  };
  const store = createCmsStore({ async getConnection() { return connection; } });
  assert.equal(await store.createAndPublishIssue(actor, 'Neue Ausgabe', 'Inhalt', '2026/27', '', []), 93);
  assert.ok(statements.some(({ sql, params }) => sql.startsWith('UPDATE issue_sequence SET next_number') && params[0] === 94));
});

test('Steckbrief-Löschen sperrt die Zeile und verschiebt nur eigene offene Einreichungen', async () => {
  const statements = [];
  let row = { ownerUuid: actor, status: 'submitted', title: 'Mein Steckbrief', storedName: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const connection = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.startsWith('SELECT owner_uuid AS ownerUuid, status, title, stored_name AS storedName')) return row ? [row] : [];
      return { affectedRows: 1 };
    },
  };
  const store = createCmsStore({ async getConnection() { return connection; } });
  assert.equal(await store.deleteSubmission(actor, 7), row.storedName);
  assert.ok(statements.some(({ sql }) => sql.endsWith('FROM submissions WHERE id = ? AND deleted_at IS NULL FOR UPDATE')));
  assert.ok(statements.some(({ sql }) => sql.startsWith('UPDATE submissions SET deleted_at = UTC_TIMESTAMP(6)')));
  assert.ok(statements.every(({ sql }) => !sql.startsWith('DELETE FROM submissions')));
  assert.ok(statements.some(({ sql, params }) => sql.startsWith('INSERT INTO audit_events') && params[1] === 'submission.delete' && params[4] === 'Mein Steckbrief'));
  statements.length = 0;
  row = { ...row, status: 'taken_over' };
  assert.equal(await store.deleteSubmission(actor, 7), null);
  assert.equal(statements.some(({ sql }) => sql.startsWith('DELETE FROM submissions')), false);
  statements.length = 0;
  row = { ...row, status: 'submitted', ownerUuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
  assert.equal(await store.deleteSubmission(actor, 7), null);
  assert.equal(statements.some(({ sql }) => sql.startsWith('DELETE FROM submissions')), false);
});

test('Redaktionsrecht bindet Schuladresse an die erste IServ-UUID und verweigert andere UUIDs', async () => {
  const account = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const other = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let bound = null;
  let pendingBound = null;
  const statements = [];
  const marker = '2026-10-28 12:00:00.123456';
  const connection = {
    async beginTransaction() { pendingBound = bound; },
    async commit() { bound = pendingBound; },
    async rollback() { pendingBound = bound; },
    release() {},
    async query(sql, params) {
      statements.push(sql);
      if (sql.includes('FROM editor_grants WHERE email = ? FOR UPDATE')) return [{ userUuid: pendingBound, createdAt: marker }];
      if (sql.startsWith('UPDATE editor_grants SET user_uuid')) { pendingBound = params[0]; return { affectedRows: 1 }; }
      if (sql.startsWith('INSERT INTO audit_events')) {
        assert.deepEqual(params, [account, 'editor.bind', 'editor', null, 'melanie@school.example']);
        return { affectedRows: 1 };
      }
      if (sql.startsWith('INSERT INTO daily_usage')) return { affectedRows: 1 };
      throw new Error(`Unerwartete Transaktionsabfrage: ${sql}`);
    },
  };
  const pool = {
    async query(sql, params) {
      statements.push(sql);
      if (sql.startsWith('SELECT email, user_uuid AS userUuid FROM editor_grants')) return [{ email: 'melanie@school.example', userUuid: bound }];
      if (sql.startsWith('SELECT DATE_FORMAT(created_at')) return [{ createdAt: marker }];
      throw new Error(`Unerwartete Pool-Abfrage: ${sql}`);
    },
    async getConnection() { return connection; },
  };
  const store = createCmsStore(pool);
  assert.equal(await store.hasEditorGrant({ uuid: account, email: 'melanie@school.example' }, async () => true), true);
  assert.equal(bound, account);
  assert.equal(await store.hasEditorGrant({ uuid: other, email: 'melanie@school.example' }), false);
  assert.equal(statements.filter((sql) => sql.startsWith('UPDATE editor_grants')).length, 1);
  assert.equal(statements.filter((sql) => sql.startsWith('INSERT INTO audit_events')).length, 1);
  assert.equal(await store.hasEditorGrant({ uuid: account, email: null }), true);
});

test('Bearbeiten eines veröffentlichten Updates protokolliert den Vorgang ohne neue Textversion', async () => {
  const statements = [];
  let committed = false;
  const connection = {
    async beginTransaction() {},
    async commit() { committed = true; },
    async rollback() {},
    release() {},
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.startsWith('SELECT title, body, body_html')) return [{ title: 'Alter Titel', body: 'Alter Text', bodyHtml: null, status: 'published' }];
      return { affectedRows: 1 };
    },
  };
  const store = createCmsStore({ async getConnection() { return connection; } });

  assert.equal(await store.editUpdate(actor, 7, 'Neuer Titel', 'Neuer Text', 'published_edit'), true);
  assert.equal(committed, true);
  assert.ok(statements.some(({ sql }) => sql.startsWith('UPDATE updates SET title')));
  assert.ok(statements.some(({ sql, params }) => sql.startsWith('INSERT INTO audit_events') && params[1] === 'update.published_edit' && params[3] === '7' && params[4] === 'Neuer Titel'));
  assert.ok(statements.every(({ sql }) => !sql.includes('update_versions')));
});

test('Bearbeiten einer Ausgabe ersetzt Beitragsstände und Steckbriefe in einer Transaktion', async () => {
  const statements = [];
  let committed = false;
  const connection = {
    async beginTransaction() {},
    async commit() { committed = true; },
    async rollback() {},
    release() {},
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.startsWith('SELECT id FROM issues')) return [{ id: 9 }];
      if (sql.startsWith('SELECT id, update_id AS updateId')) return [{ id: 23, updateId: null, title: 'Früherer Beitrag', body: 'Alter Text', bodyHtml: null }];
      if (sql.startsWith('SELECT id, title, body, body_html AS bodyHtml FROM updates')) return [{ id: 4, title: 'Neuer Beitrag', body: 'Neuer Text', bodyHtml: null }];
      if (sql.startsWith('SELECT id FROM submissions')) return [{ id: 5 }];
      if (sql.startsWith('SELECT contribution_id AS id FROM issue_contributions')) return [];
      if (sql.startsWith('SELECT us.update_id AS updateId')) return [{ updateId: 4, submissionId: 5, position: 1 }];
      return { affectedRows: 1 };
    },
  };
  const store = createCmsStore({ async getConnection() { return connection; } });

  assert.equal(await store.editPublishedIssue(actor, 93, 'Ausgabe korrigiert', 'Grußwort', 'Oktober 2026', ['4'], ['5'], ['23']), true);
  assert.equal(committed, true);
  assert.equal(statements.filter(({ sql }) => sql.startsWith('INSERT INTO issue_updates')).length, 2);
  assert.equal(statements.filter(({ sql }) => sql.startsWith('INSERT INTO issue_submissions')).length, 1);
  assert.equal(statements.some(({ sql }) => sql.includes('FROM update_submissions')), false);
  assert.ok(statements.some(({ sql, params }) => sql.startsWith('UPDATE issues SET title') && params[3] === 'Oktober 2026'));
  assert.ok(statements.some(({ sql, params }) => sql.startsWith('INSERT INTO audit_events') && params[1] === 'issue.edit' && params[3] === '93' && params[4] === 'Ausgabe korrigiert'));
});

test('Bereits in einer Ausgabe verwendeter Kollegenbeitrag darf erneut übernommen werden', async () => {
  const statements = [];
  let committed = false;
  const connection = {
    async beginTransaction() {},
    async commit() { committed = true; },
    async rollback() {},
    release() {},
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.startsWith('SELECT next_number AS nextNumber')) return [{ nextNumber: 94 }];
      if (sql.startsWith('SELECT number FROM issues')) return [{ number: 93 }];
      if (sql.startsWith('INSERT INTO issues')) return { insertId: 9 };
      if (sql.startsWith('SELECT c.id, c.title')) return [{ id: 5, title: 'Schulveranstaltung', body: 'Bericht', bodyHtml: null, status: 'taken_over', author: 'Lea Test', usedBefore: 1 }];
      return { affectedRows: 1 };
    },
  };
  const store = createCmsStore({ async getConnection() { return connection; } });
  assert.equal(await store.createAndPublishIssue(actor, 'Zweite Ausgabe', '', '2026/27', '', [], null, [], ['5']), 94);
  assert.equal(committed, true);
  assert.ok(statements.some(({ sql, params }) => sql.startsWith('INSERT INTO issue_contributions') && params[1] === 5));
});

test('Veröffentlichte Ausgabe liest alle Bestandteile aus demselben Datenbankstand', async () => {
  const original = {
    issue: { number: 95, title: 'Alter Titel' },
    updates: [{ snapshotId: 1, title: 'Alter Beitrag' }],
    contributions: [{ contributionId: 2, title: 'Alter Bericht' }],
    attachments: [{ id: 3, title: 'Alter Steckbrief' }],
  };
  const changed = {
    issue: { number: 95, title: 'Neuer Titel' },
    updates: [{ snapshotId: 4, title: 'Neuer Beitrag' }],
    contributions: [{ contributionId: 5, title: 'Neuer Bericht' }],
    attachments: [{ id: 6, title: 'Neuer Steckbrief' }],
  };
  let live = original;
  let snapshot;
  let committed = 0;
  let released = 0;
  const statements = [];
  const read = (sql, data) => {
    if (sql.includes('FROM issues WHERE status =')) return [data.issue];
    if (sql.includes('FROM issue_updates iu')) return data.updates;
    if (sql.includes('FROM issue_contributions ic')) return data.contributions;
    if (sql.includes('FROM issue_submissions isu')) return data.attachments;
    throw new Error(`Unerwartete SQL-Abfrage: ${sql}`);
  };
  const pool = {
    async query(sql) {
      const rows = read(sql, live);
      if (sql.includes('FROM issues WHERE status =')) live = changed;
      return rows;
    },
    async getConnection() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ') return {};
          if (sql === 'START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT') { snapshot = live; return {}; }
          const rows = read(sql, snapshot);
          if (sql.includes('FROM issues WHERE status =')) live = changed;
          return rows;
        },
        async commit() { committed++; },
        async rollback() {},
        release() { released++; },
      };
    },
  };

  const issue = await createCmsStore(pool).getPublishedIssue(95);
  assert.equal(issue.title, 'Alter Titel');
  assert.equal(issue.updates[0].title, 'Alter Beitrag');
  assert.equal(issue.contributions[0].title, 'Alter Bericht');
  assert.equal(issue.attachments[0].title, 'Alter Steckbrief');
  assert.equal(statements[0], 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  assert.equal(statements[1], 'START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT');
  assert.equal(committed, 1);
  assert.equal(released, 1);
});

test('Ausgaben-Leseverbindung wird auch bei fehlender Ausgabe und Abfragefehler freigegeben', async () => {
  let releaseCount = 0;
  let rollbackCount = 0;
  let fail = false;
  const pool = {
    async getConnection() {
      return {
        async query(sql) {
          if (sql.startsWith('SELECT number')) {
            if (fail) throw new Error('Abfragefehler');
            return [];
          }
          return {};
        },
        async commit() {},
        async rollback() { rollbackCount++; },
        release() { releaseCount++; },
      };
    },
  };
  const store = createCmsStore(pool);
  assert.equal(await store.getPublishedIssue(95), null);
  assert.equal(releaseCount, 1);
  fail = true;
  await assert.rejects(store.getPublishedIssue(95), /Abfragefehler/);
  assert.equal(releaseCount, 2);
  assert.equal(rollbackCount, 1);
});

test('Redaktionsliste erkennt über die Serverkonfiguration aktive Konten an ihrer IServ-Adresse', async () => {
  const configured = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.startsWith('SELECT g.email')) return [
        { email: 'gebunden@school.example', userUuid: actor, name: 'Gebunden' },
        { email: 'konfig@school.example', userUuid: null, name: null },
        { email: 'offen@school.example', userUuid: null, name: null },
      ];
      if (sql.startsWith('SELECT LOWER(email)')) return [{ email: 'konfig@school.example', name: 'Konfiguriert' }];
      throw new Error(`Unerwartete Abfrage: ${sql}`);
    },
  };
  const store = createCmsStore(pool);
  const grants = await store.listEditorGrants([configured, 'keine-uuid']);
  assert.deepEqual(grants.map(({ email, configured: isConfigured, name }) => [email, isConfigured, name]), [
    ['gebunden@school.example', false, 'Gebunden'],
    ['konfig@school.example', true, 'Konfiguriert'],
    ['offen@school.example', false, null],
  ]);
  assert.deepEqual(queries[1].params, [configured]);
  assert.match(queries[1].sql, /user_uuid IN \(\?\)/);
  queries.length = 0;
  assert.ok((await store.listEditorGrants([])).every((grant) => grant.configured === false));
  assert.equal(queries.length, 1);
});

test('Versandstatus mehrerer Ausgaben kommt aus einer parametrisierten Abfrage', async () => {
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      return [{ number: 93, status: 'sent' }];
    },
  };
  const store = createCmsStore(pool);
  const statuses = await store.issueMailStatuses([93, 94, '93']);
  assert.equal(statuses.get(93), 'sent');
  assert.equal(statuses.get(94), undefined);
  assert.deepEqual(queries[0].params, [93, 94]);
  assert.match(queries[0].sql, /IN \(\?,\?\)/);
  assert.equal(await store.issueMailStatus(93), 'sent');
  assert.equal(await store.issueMailStatus(95), null);
  queries.length = 0;
  assert.equal((await store.issueMailStatuses([])).size, 0);
  assert.equal(queries.length, 0);
  await assert.rejects(store.issueMailStatuses(['x']));
});

test('Redaktions-PDF: Dateiname wird bereinigt, Größe und Typ geprüft, Freigabe über Link oder eingebettete Seite', async () => {
  assert.equal(editorPdfFileName('C:\\Pfad\\Elternbrief.PDF'), 'Elternbrief.pdf');
  assert.equal(editorPdfFileName('../../etc/passwd'), 'passwd.pdf');
  assert.equal(editorPdfFileName('Plan "neu" <final>.pdf'), 'Plan neu final.pdf');
  assert.equal(editorPdfFileName('Zeile\nUmbruch.pdf'), 'ZeileUmbruch.pdf');
  assert.equal(editorPdfFileName('.pdf'), null);
  assert.equal(editorPdfFileName('...'), null);
  assert.equal(editorPdfFileName(''), null);
  assert.equal(editorPdfFileName(`${'x'.repeat(300)}.pdf`).length, 194);
  const statements = [];
  const connection = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async query(sql, params) { statements.push({ sql, params }); return sql.startsWith('INSERT INTO editor_images') ? { insertId: 12 } : { affectedRows: 1 }; },
  };
  const queries = [];
  const store = createCmsStore({ async getConnection() { return connection; }, async query(sql, params) { queries.push({ sql, params }); return [{ allowed: 1 }]; } });
  const name = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await store.createEditorImage(actor, name, 'application/pdf', 9 * 1024 * 1024, 'Elternbrief.pdf');
  const insert = statements.find(({ sql }) => sql.startsWith('INSERT INTO editor_images'));
  assert.deepEqual(insert.params, [name, 'application/pdf', 9 * 1024 * 1024, 'Elternbrief.pdf', actor]);
  const auditRow = statements.find(({ sql }) => sql.startsWith('INSERT INTO audit_events'));
  assert.deepEqual(auditRow.params.slice(1), ['editor_pdf.upload', 'editor_pdf', '12', 'Elternbrief.pdf']);
  await assert.rejects(store.createEditorImage(actor, name, 'application/pdf', 11 * 1024 * 1024, 'Gross.pdf'), /Redaktionsbild/);
  await assert.rejects(store.createEditorImage(actor, name, 'application/pdf', 100, '../x.pdf'), /Dateiname/);
  await assert.rejects(store.createEditorImage(actor, name, 'application/pdf', 100, null), /Dateiname/);
  await assert.rejects(store.createEditorImage(actor, name, 'image/png', 4 * 1024 * 1024), /Redaktionsbild/);
  await assert.rejects(store.createEditorImage(actor, name, 'image/png', 100, 'Bild.pdf'), /Dateiname/);
  await store.createEditorImage(actor, name, 'image/png', 100);
  assert.equal(statements.filter(({ sql }) => sql.startsWith('INSERT INTO editor_images')).at(-1).params[3], null);
  assert.equal(await store.isEditorImagePublished(name, 'application/pdf'), true);
  assert.deepEqual(queries.at(-1).params, Array(4).fill(`/bbsinfo/editor-files/${name}`));
  await store.isEditorImagePublished(name);
  assert.deepEqual(queries.at(-1).params, Array(4).fill(`src="/bbsinfo/editor-images/${name}"`));
});

test('Readiness verlangt die Migration für Redaktions-PDFs', async () => {
  const pool = (columns) => ({
    async query(sql) {
      if (sql.includes('information_schema.tables')) return [{ n: sql.includes('photo_albums') ? 7 : 21 }];
      if (sql.includes('information_schema.columns')) {
        if (sql.includes('source_photo_id')) { assert.match(sql, /column_name IN \('source_photo_id', 'file_name'\)/); return [{ n: columns }]; }
        return [{ n: 16 }];
      }
      return [];
    },
  });
  await assert.rejects(createCmsStore(pool(4)).ready(), /Datenbankspalten fehlen/);
  await createCmsStore(pool(5)).ready();
});

test('Beitrag bearbeiten nimmt abgewählte Steckbriefe heraus, ohne fremde Zuordnungen zuzulassen', async () => {
  const run = async (keep, attached = [3, 5]) => {
    const statements = [];
    const connection = {
      async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
      async query(sql, params) {
        statements.push({ sql, params });
        if (sql.startsWith('SELECT title, body, body_html')) return [{ title: 'Eintritt', body: 'Text', bodyHtml: null, status: 'published' }];
        if (sql.startsWith('SELECT submission_id AS submissionId FROM update_submissions')) return attached.map((submissionId) => ({ submissionId }));
        return { affectedRows: 1 };
      },
    };
    const store = createCmsStore({ async getConnection() { return connection; } });
    const result = await store.editUpdate(actor, 14, 'Eintritt', 'Text', 'published_edit', null, keep);
    return { result, statements };
  };
  const detach = await run(['5']);
  assert.equal(detach.result, true);
  const removed = detach.statements.find(({ sql }) => sql.startsWith('DELETE FROM update_submissions'));
  assert.deepEqual(removed.params, [14, 3]);
  assert.ok(!detach.statements.some(({ sql }) => sql.startsWith('UPDATE updates')), 'Text unverändert bleibt unangetastet');
  const audits = detach.statements.filter(({ sql }) => sql.startsWith('INSERT INTO audit_events')).map(({ params }) => params[1]);
  assert.deepEqual(audits, ['update.published_edit', 'submission.detach']);
  const untouched = await run(null);
  assert.ok(!untouched.statements.some(({ sql }) => sql.includes('update_submissions')), 'ohne Auswahl keine Zuordnungsabfrage');
  const unchanged = await run(['3', '5']);
  assert.ok(!unchanged.statements.some(({ sql }) => sql.startsWith('DELETE') || sql.startsWith('INSERT INTO audit_events')));
  await assert.rejects(run(['9']), /Ungültige Änderung/);
  await assert.rejects(run(Array.from({ length: 21 }, (_, i) => String(i + 1))), /Ungültige Änderung/);
});

test('Steckbrief im Papierkorb wird sofort endgültig gelöscht, verknüpfte nie', async () => {
  const run = async ({ trashed = true, used = 0, failRemove = false } = {}) => {
    const statements = [];
    const removed = [];
    let rolledBack = false;
    const connection = {
      async beginTransaction() {}, async commit() {}, async rollback() { rolledBack = true; }, release() {},
      async query(sql, params) {
        statements.push({ sql, params });
        if (sql.startsWith('SELECT title, stored_name')) return trashed ? [{ title: 'Test', storedName: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }] : [];
        if (sql.startsWith('SELECT (EXISTS')) return [{ used }];
        return { affectedRows: 1, insertId: 1 };
      },
    };
    const store = createCmsStore({ async getConnection() { return connection; } });
    const result = await store.purgeTrashedSubmission(actor, 7, async (name) => { if (failRemove) throw new Error('EIO'); removed.push(name); });
    return { result, statements, removed, rolledBack };
  };
  const ok = await run();
  assert.equal(ok.result, true);
  assert.deepEqual(ok.removed, ['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee']);
  assert.ok(ok.statements.some(({ sql, params }) => sql === 'DELETE FROM submissions WHERE id = ?' && params[0] === 7));
  assert.ok(ok.statements.some(({ sql, params }) => sql.startsWith('INSERT INTO audit_events') && params[1] === 'submission.purge'));
  assert.match(ok.statements[0].sql, /deleted_at IS NOT NULL FOR UPDATE/);
  for (const options of [{ trashed: false }, { used: 1 }]) {
    const blocked = await run(options);
    assert.equal(blocked.result, false);
    assert.deepEqual(blocked.removed, []);
    assert.ok(!blocked.statements.some(({ sql }) => sql.startsWith('DELETE')));
  }
  await assert.rejects(run({ failRemove: true }));
});
