// Public decoy website: a tiny notes app (page + JSON API) served at `/`
// so the domain looks like an ordinary website to anyone who probes it.
// It is unauthenticated by design, so it is kept bounded: short notes,
// a row cap that evicts the oldest, and a small JSON body limit.
'use strict';

const express = require('express');
const { db } = require('./db');

const MAX_NOTES = 50;
const MAX_NOTE_LENGTH = 200;

const router = express.Router();
const parseJson = express.json({ limit: '2kb' });

function listNotes() {
  return db.prepare('SELECT id, body, created_at FROM decoy_notes ORDER BY id DESC').all();
}

function addNote(body) {
  db.prepare('INSERT INTO decoy_notes (body) VALUES (?)').run(body);
  // Keep storage bounded: delete everything except the newest MAX_NOTES rows.
  db.prepare(
    'DELETE FROM decoy_notes WHERE id NOT IN (SELECT id FROM decoy_notes ORDER BY id DESC LIMIT ?)'
  ).run(MAX_NOTES);
}

router.get('/', (req, res) => {
  res.render('decoy');
});

router.get('/api/notes', (req, res) => {
  res.json(listNotes());
});

router.post('/api/notes', parseJson, (req, res) => {
  const text = req.body && typeof req.body.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > MAX_NOTE_LENGTH) {
    return res.status(400).json({ error: 'invalid' });
  }
  addNote(text);
  res.status(201).json(listNotes());
});

router.delete('/api/notes/:id', (req, res) => {
  db.prepare('DELETE FROM decoy_notes WHERE id = ?').run(Number(req.params.id) || 0);
  res.json(listNotes());
});

module.exports = { router };
