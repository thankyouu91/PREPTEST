/**
 * A process that only marks papers.
 *
 * The Worker (cloudflare/src/index.js) starts containers running this instead of
 * server.js while more papers are waiting than the exam server should be marking
 * itself. They share nothing but the database: a paper is taken with claim() in
 * server/ai-marking-run.js, so any number of these may run, and may be stopped at
 * any moment.
 */
'use strict';

const http = require('node:http');

(async () => {
  await require('./secrets').load();
  const db = require('./db');
  await db.connectEngine();

  const { startSweeper, CONCURRENCY } = require('./ai-marking-run');
  startSweeper({ firstMs: 1, everyMs: 5e3, limit: CONCURRENCY * 2 });

  http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, country: process.env.CLOUDFLARE_COUNTRY_A2 }));
  }).listen(process.env.PORT || 3000, () => console.log('[marker] marking ' + CONCURRENCY + ' papers at a time'));

  /* As the container's first process it would otherwise ignore the signal. */
  process.on('SIGTERM', () => process.exit(0));
})().catch(e => {
  console.error('The marker could not start: ' + ((e && e.message) || e));
  process.exit(1);
});
