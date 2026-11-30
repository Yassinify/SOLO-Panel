// Public decoy website at `/`, so the domain looks like an ordinary website.
// People in a browser get a countdown page; bots get a small public notebook
// backed by a notes API. The countdown is one self-contained file, sent as is.
'use strict';

const path = require('path');
const express = require('express');
const { db } = require('./db');

const COUNTDOWN_PAGE = path.join(__dirname, 'views', 'countdown.html');

// The notes API is public and unauthenticated, so it is strictly bounded.
const MAX_NOTE_LENGTH = 200;
const MAX_NOTES = 50;

// Names that automated clients commonly put in their User-Agent.
// "Cubot" is a phone brand, so its "bot" must not match.
const BOT_USER_AGENT = /(?<!cu)bot|crawl|spider|slurp|preview|headless|phantom|scan|curl|wget|python|httpclient|facebookexternalhit|whatsapp/i;

// Best guess from request headers only. Every mainstream browser sends a
// "Mozilla/" User-Agent, accepts HTML and states a language. A client that
// copies all of these is indistinguishable here and counts as a person.
function isBotRequest(req) {
  const userAgent = req.get('user-agent') || '';
  const accept = req.get('accept') || '';
  return (
    !userAgent.startsWith('Mozilla/') ||
    BOT_USER_AGENT.test(userAgent) ||
    !accept.includes('text/html') ||
    !req.get('accept-language')
  );
}

function listNotes() {
  return db.prepare('SELECT id, body, created_at FROM decoy_notes ORDER BY id DESC').all();
}

const router = express.Router();
const parseJson = express.json({ limit: '2kb' });

router.get('/', (req, res) => {
  if (isBotRequest(req)) {
    return res.render('decoy');
  }
  res.sendFile(COUNTDOWN_PAGE);
});

router.get('/api/notes', (req, res) => {
  res.json(listNotes());
});

router.post('/api/notes', parseJson, (req, res) => {
  const text = req.body && typeof req.body.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > MAX_NOTE_LENGTH) {
    return res.status(400).json({ error: 'invalid' });
  }
  db.prepare('INSERT INTO decoy_notes (body) VALUES (?)').run(text);
  db.prepare('DELETE FROM decoy_notes WHERE id NOT IN (SELECT id FROM decoy_notes ORDER BY id DESC LIMIT ?)').run(MAX_NOTES);
  res.status(201).json(listNotes());
});

router.delete('/api/notes/:id', (req, res) => {
  db.prepare('DELETE FROM decoy_notes WHERE id = ?').run(Number(req.params.id) || 0);
  res.json(listNotes());
});

module.exports = { router, isBotRequest };
