import { afterAll, beforeAll, expect, test } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerStaticRoutes } from './static';

// Clip and sound media must come from the live media root (the test fixtures here),
// not from a dist/ snapshot: a file added after the last build used to be answered
// with index.html, which the overlay then failed to play.

let server: Server;
let base = '';

beforeAll(async () => {
  const app = express();
  registerStaticRoutes(app);
  server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});

test('a clip in the media root is served as video', async () => {
  const response = await fetch(`${base}/clips/dinosaur.mp4`);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('video/mp4');
  expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
});

test('a sound in a nested folder is served as audio', async () => {
  const response = await fetch(`${base}/sounds/quacks/quack-1.mp3`);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('audio/mpeg');
});

test('video answers range requests, so a clip can seek and stream', async () => {
  const response = await fetch(`${base}/clips/dinosaur.mp4`, { headers: { Range: 'bytes=0-9' } });
  expect(response.status).toBe(206);
  expect((await response.arrayBuffer()).byteLength).toBe(10);
});

test('a missing media file is a 404, never the dashboard page', async () => {
  const response = await fetch(`${base}/clips/not-there.mp4`);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain('<div id="root"');
});

test('the media mount cannot be walked out of', async () => {
  const response = await fetch(`${base}/clips/..%2f..%2fREADME.md`);
  expect(response.status).not.toBe(200);
});
