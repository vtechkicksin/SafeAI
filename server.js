'use strict';
// Placeholder from subtask 1 (project setup). Subtask 4 replaces this with the real API.
const http = require('node:http');

const PORT = Number(process.env.PORT) || 3000;

http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Setup OK. The dashboard is not built yet.\n');
  })
  .listen(PORT, () => console.log(`Listening on http://localhost:${PORT}`));
