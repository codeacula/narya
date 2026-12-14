import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ActionRunResult, TriggerGatesResponse } from '../shared/api';
import { createAction } from './actions';
import { getOverlayToken, requireDashboardToken } from './auth';
import { createAutomationTrigger, deleteAutomationTrigger, registerAutomationTriggerRoutes } from './automationTriggers';
import { config } from './config';
import { db } from './db';
import { createTriggerDispatcher } from './triggerDispatcher';

/**
 * C2: GET /api/automation/triggers/:id/gates is what the trigger editor reads to say
 * why a trigger didn't fire. Operator-only, like the rest of /api/automation.
 */
describe('GET /api/automation/triggers/:id/gates', () => {
  const OPERATOR = 'trigger-gates-operator-token';
  let server: Server;
  let base = '';
  let savedToken = '';
  let triggerId = '';
  let actionId = '';
  const dispatcher = createTriggerDispatcher({
    runAction: async (id): Promise<ActionRunResult> => ({ actionId: id, status: 'succeeded', steps: [], ranAt: new Date().toISOString() }),
    getActiveModuleId: () => null,
    getBotLogin: () => null,
  });

  beforeAll(async () => {
    savedToken = config.dashboardToken;
    config.dashboardToken = OPERATOR;
    actionId = createAction({
      name: 'triggerGatesRoute.test action', description: '', enabled: true,
      steps: [{ type: 'send_chat', enabled: true, delayMs: 0, payload: { template: 'hi', sender: 'bot' } }],
    }).id;
    triggerId = createAutomationTrigger({
      kind: 'dashboard_slash', name: 'Gated slash', actions: [{ actionId, position: 0, enabled: true }],
      conditions: [{ field: 'login', op: 'eq', value: 'friend' }], moduleId: null, enabled: true,
      globalCooldownMs: 0, userCooldownMs: 0, config: { command: '/gatesroutetest', aliases: [] },
    }).id;

    const app = express();
    app.use(express.json());
    app.use('/api', requireDashboardToken);
    registerAutomationTriggerRoutes(app, dispatcher);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    config.dashboardToken = savedToken;
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    deleteAutomationTrigger(triggerId);
    db.prepare('delete from action_steps where action_id = ?').run(actionId);
    db.prepare('delete from actions where id = ?').run(actionId);
  });

  const operator = { Authorization: `Bearer ${OPERATOR}` };

  test('lists the reasons, newest first', async () => {
    const empty = await fetch(`${base}/api/automation/triggers/${triggerId}/gates`, { headers: operator });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ gates: [] });

    await dispatcher.handleSlashCommand('/gatesroutetest stranger');

    const response = await fetch(`${base}/api/automation/triggers/${triggerId}/gates`, { headers: operator });
    const body = await response.json() as TriggerGatesResponse;
    expect(body.gates).toHaveLength(1);
    expect(body.gates[0]).toMatchObject({ reason: 'condition', detail: "its conditions weren't met", login: 'stranger' });
  });

  test('an unknown trigger is a 404', async () => {
    const response = await fetch(`${base}/api/automation/triggers/nope/gates`, { headers: operator });
    expect(response.status).toBe(404);
  });

  test('the overlay token cannot read it', async () => {
    const response = await fetch(`${base}/api/automation/triggers/${triggerId}/gates?token=${getOverlayToken()}`);
    expect(response.status).toBe(403);
  });
});
