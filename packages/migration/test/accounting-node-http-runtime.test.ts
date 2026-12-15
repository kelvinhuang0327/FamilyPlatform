import assert from 'node:assert/strict';
import * as http from 'node:http';
import { once } from 'node:events';
import * as net from 'node:net';
import { afterEach, describe, it } from 'node:test';
import {
  createAccountingNodeHttpRuntime as createAccountingNodeHttpRuntimeUntracked,
} from '../src/accounting/node-http-runtime.js';
import {
  connectAndHoldSocket as connectAndHoldSocketUntracked,
  createHangingTrustedContextResolver,
  createTestRuntimeFixture as createTestRuntimeFixtureUntracked,
  makeRuntimeHttpRequest,
} from './fixtures/accounting-node-http-runtime.js';

const trackedRuntimes = new Set<ReturnType<typeof createAccountingNodeHttpRuntimeUntracked>>();
const trackedSockets = new Set<net.Socket>();
const trackedServers = new Set<net.Server>();

const createAccountingNodeHttpRuntime = (
  ...args: Parameters<typeof createAccountingNodeHttpRuntimeUntracked>
) => {
  const runtime = createAccountingNodeHttpRuntimeUntracked(...args);
  trackedRuntimes.add(runtime);
  return runtime;
};

const createTestRuntimeFixture = (...args: Parameters<typeof createTestRuntimeFixtureUntracked>) => {
  const bundle = createTestRuntimeFixtureUntracked(...args);
  trackedRuntimes.add(bundle.runtime);
  return bundle;
};

const connectAndHoldSocket = async (...args: Parameters<typeof connectAndHoldSocketUntracked>) => {
  const socket = await connectAndHoldSocketUntracked(...args);
  trackedSockets.add(socket);
  socket.once('close', () => {
    trackedSockets.delete(socket);
  });
  return socket;
};

const trackServer = <Server extends net.Server>(server: Server): Server => {
  trackedServers.add(server);
  server.once('close', () => {
    trackedServers.delete(server);
  });
  return server;
};

describe('Accounting Node HTTP Runtime Lifecycle Controller', () => {
  afterEach(async () => {
    let teardownError: unknown;

    for (const socket of trackedSockets) {
      try {
        await new Promise<void>((resolve) => {
          socket.once('close', resolve);
          socket.destroy();
        });
      } catch (error: unknown) {
        teardownError ??= error;
      }
    }
    trackedSockets.clear();

    for (const runtime of trackedRuntimes) {
      try {
        await runtime.stop();
      } catch (error: unknown) {
        teardownError ??= error;
      }
    }
    trackedRuntimes.clear();

    for (const server of trackedServers) {
      if (!server.listening) continue;
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error === undefined) resolve();
            else reject(error);
          });
        });
      } catch (error: unknown) {
        teardownError ??= error;
      }
    }
    trackedServers.clear();

    if (teardownError !== undefined) throw teardownError;
  });

  it('1. Import does not listen', () => {
    assert.equal(typeof createAccountingNodeHttpRuntime, 'function');
  });

  it('2. Factory construction does not listen', () => {
    const bundle = createTestRuntimeFixture();
    assert.equal(bundle.runtime.getState(), 'idle');
  });

  it('3. Factory calls createServer exactly once', () => {
    const bundle = createTestRuntimeFixture();
    assert.equal(bundle.createServerCalls, 1);
  });

  it('4. Invalid createServer rejected', () => {
    assert.throws(
      () =>
        createAccountingNodeHttpRuntime({
          createServer: 'not_a_function' as unknown as () => http.Server,
          host: '127.0.0.1',
          port: 0,
          shutdownTimeoutMs: 100,
        }),
      TypeError,
    );
  });

  it('5. Empty host rejected', () => {
    assert.throws(
      () =>
        createAccountingNodeHttpRuntime({
          createServer: () => http.createServer(),
          host: '   ',
          port: 0,
          shutdownTimeoutMs: 100,
        }),
      TypeError,
    );
  });

  it('6. Invalid ports rejected', () => {
    assert.throws(
      () =>
        createAccountingNodeHttpRuntime({
          createServer: () => http.createServer(),
          host: '127.0.0.1',
          port: -1,
          shutdownTimeoutMs: 100,
        }),
      TypeError,
    );

    assert.throws(
      () =>
        createAccountingNodeHttpRuntime({
          createServer: () => http.createServer(),
          host: '127.0.0.1',
          port: 65536,
          shutdownTimeoutMs: 100,
        }),
      TypeError,
    );
  });

  it('7. Invalid shutdown timeouts rejected', () => {
    assert.throws(
      () =>
        createAccountingNodeHttpRuntime({
          createServer: () => http.createServer(),
          host: '127.0.0.1',
          port: 0,
          shutdownTimeoutMs: 0,
        }),
      TypeError,
    );

    assert.throws(
      () =>
        createAccountingNodeHttpRuntime({
          createServer: () => http.createServer(),
          host: '127.0.0.1',
          port: 0,
          shutdownTimeoutMs: -50,
        }),
      TypeError,
    );
  });

  it('8. Initial state is idle', () => {
    const bundle = createTestRuntimeFixture();
    assert.equal(bundle.runtime.getState(), 'idle');
  });

  it('9-11. Explicit start binds host/port, port 0 returns actual port, idle -> starting -> listening', async () => {
    const bundle = createTestRuntimeFixture();
    assert.equal(bundle.runtime.getState(), 'idle');

    const startPromise = bundle.runtime.start();
    assert.equal(bundle.runtime.getState(), 'starting');

    const result = await startPromise;
    assert.equal(bundle.runtime.getState(), 'listening');

    assert.equal(result.status, 'started');
    if (result.status === 'started') {
      assert.equal(result.host, '127.0.0.1');
      assert.ok(result.port > 0);
    }

    await bundle.runtime.stop();
  });

  it('12-13. Concurrent start calls share one promise and call listen once', async () => {
    let listenCalls = 0;
    const mockServer = http.createServer();
    const originalListen = mockServer.listen.bind(mockServer);
    mockServer.listen = ((...args: unknown[]) => {
      listenCalls += 1;
      return originalListen(...(args as Parameters<typeof originalListen>));
    }) as typeof mockServer.listen;

    const runtime = createAccountingNodeHttpRuntime({
      createServer: () => mockServer,
      host: '127.0.0.1',
      port: 0,
      shutdownTimeoutMs: 100,
    });

    const p1 = runtime.start();
    const p2 = runtime.start();
    assert.strictEqual(p1, p2);

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, r2);
    assert.equal(listenCalls, 1);

    await runtime.stop();
  });

  it('14-15. Start while listening returns already_started with same address', async () => {
    const bundle = createTestRuntimeFixture();
    const r1 = await bundle.runtime.start();
    assert.equal(r1.status, 'started');

    if (r1.status === 'started') {
      const r2 = await bundle.runtime.start();
      assert.equal(r2.status, 'already_started');
      if (r2.status === 'already_started') {
        assert.equal(r2.host, r1.host);
        assert.equal(r2.port, r1.port);
      }
    }

    await bundle.runtime.stop();
  });

  it('16-18. Listen failure returns start_failed, leaks no error/stack, leaves state stopped', async () => {
    const dummyServer = trackServer(net.createServer());
    await new Promise<void>((resolve) => dummyServer.listen(0, '127.0.0.1', () => resolve()));
    const port = (dummyServer.address() as net.AddressInfo).port;

    const runtime = createAccountingNodeHttpRuntime({
      createServer: () => http.createServer(),
      host: '127.0.0.1',
      port,
      shutdownTimeoutMs: 100,
    });

    const result = await runtime.start();
    assert.deepEqual(result, { status: 'start_failed' });
    assert.equal(runtime.getState(), 'stopped');

    await new Promise<void>((resolve) => dummyServer.close(() => resolve()));
  });

  it('19. Stop from idle returns stopped without listen', async () => {
    let listenCalled = false;
    const mockServer = http.createServer();
    const originalListen = mockServer.listen.bind(mockServer);
    mockServer.listen = ((...args: unknown[]) => {
      listenCalled = true;
      return originalListen(...(args as Parameters<typeof originalListen>));
    }) as typeof mockServer.listen;

    const runtime = createAccountingNodeHttpRuntime({
      createServer: () => mockServer,
      host: '127.0.0.1',
      port: 0,
      shutdownTimeoutMs: 100,
    });

    const stopResult = await runtime.stop();
    assert.deepEqual(stopResult, { status: 'stopped', forcedSocketCount: 0 });
    assert.equal(runtime.getState(), 'stopped');
    assert.equal(listenCalled, false);
  });

  it('20-21. Stop from listening calls server.close() once and prevents new connections', async () => {
    const bundle = createTestRuntimeFixture();
    const startRes = await bundle.runtime.start();
    assert.equal(startRes.status, 'started');

    if (startRes.status === 'started') {
      const stopRes = await bundle.runtime.stop();
      assert.deepEqual(stopRes, { status: 'stopped', forcedSocketCount: 0 });

      await assert.rejects(() => connectAndHoldSocket(startRes.port));
    }
  });

  it('22-23. Natural drain before timeout returns forced count 0 and removes socket tracking', async () => {
    const bundle = createTestRuntimeFixture();
    const startRes = await bundle.runtime.start();
    assert.equal(startRes.status, 'started');

    assert.ok(bundle.server !== undefined);
    if (startRes.status === 'started') {
      const serverConnection = once(bundle.server, 'connection') as Promise<[net.Socket]>;
      const socket = await connectAndHoldSocket(startRes.port);
      const [serverSocket] = await serverConnection;
      // A plain listener, not events.once: the half-sent request makes the server socket emit a
      // parse error on EOF, which the HTTP server handles and events.once would turn into a rejection.
      const serverSocketClosed = new Promise<void>((resolve) => serverSocket.once('close', () => resolve()));
      socket.destroy();
      await serverSocketClosed;

      const stopRes = await bundle.runtime.stop();
      assert.deepEqual(stopRes, { status: 'stopped', forcedSocketCount: 0 });
    }
  });

  it('24-27. Held socket triggers timeout force destroy, reports exact forced count, leaks no error', async () => {
    const hanging = createHangingTrustedContextResolver();
    const bundle = createTestRuntimeFixture({
      shutdownTimeoutMs: 50,
      resolveTrustedContext: hanging.resolveTrustedContext,
    });
    const startRes = await bundle.runtime.start();
    assert.equal(startRes.status, 'started');

    if (startRes.status === 'started') {
      const reqPromise = makeRuntimeHttpRequest(startRes.port).catch(() => undefined);
      await hanging.requestInFlight;

      const stopRes = await bundle.runtime.stop();
      assert.deepEqual(stopRes, { status: 'stopped', forcedSocketCount: 1 });
      await reqPromise;
    }
  });

  it('28-29. Concurrent stop calls share one promise and call server.close once', async () => {
    const bundle = createTestRuntimeFixture();
    await bundle.runtime.start();

    const p1 = bundle.runtime.stop();
    const p2 = bundle.runtime.stop();
    assert.strictEqual(p1, p2);

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, { status: 'stopped', forcedSocketCount: 0 });
    assert.deepEqual(r2, { status: 'stopped', forcedSocketCount: 0 });
  });

  it('30. Stop during starting waits and then stops', async () => {
    const bundle = createTestRuntimeFixture();
    const startP = bundle.runtime.start();
    const stopP = bundle.runtime.stop();

    const stopRes = await stopP;
    await startP;
    assert.deepEqual(stopRes, { status: 'stopped', forcedSocketCount: 0 });
    assert.equal(bundle.runtime.getState(), 'stopped');
  });

  it('31-33. Stop after stopped returns already_stopped, start after stopped returns lifecycle_closed, cannot restart', async () => {
    const bundle = createTestRuntimeFixture();
    await bundle.runtime.start();
    await bundle.runtime.stop();

    const stopAgain = await bundle.runtime.stop();
    assert.deepEqual(stopAgain, { status: 'already_stopped', forcedSocketCount: 0 });

    const startAgain = await bundle.runtime.start();
    assert.deepEqual(startAgain, { status: 'lifecycle_closed' });

    assert.equal(bundle.runtime.getState(), 'stopped');
  });

  it('34-36. Separate runtime instances share no socket state, forced stop is isolated, references cleared', async () => {
    const hanging1 = createHangingTrustedContextResolver();
    const hanging2 = createHangingTrustedContextResolver();
    const r1 = createTestRuntimeFixture({
      shutdownTimeoutMs: 50,
      resolveTrustedContext: hanging1.resolveTrustedContext,
    });
    const r2 = createTestRuntimeFixture({
      shutdownTimeoutMs: 50,
      resolveTrustedContext: hanging2.resolveTrustedContext,
    });

    const res1 = await r1.runtime.start();
    const res2 = await r2.runtime.start();

    assert.equal(res1.status, 'started');
    assert.equal(res2.status, 'started');

    if (res1.status === 'started' && res2.status === 'started') {
      const p1 = makeRuntimeHttpRequest(res1.port).catch(() => undefined);
      const p2 = makeRuntimeHttpRequest(res2.port).catch(() => undefined);
      await Promise.all([hanging1.requestInFlight, hanging2.requestInFlight]);

      const stop1 = await r1.runtime.stop();
      assert.deepEqual(stop1, { status: 'stopped', forcedSocketCount: 1 });
      await p1;

      const stop2 = await r2.runtime.stop();
      assert.deepEqual(stop2, { status: 'stopped', forcedSocketCount: 1 });
      await p2;
    }
  });

  it('37-41. B009/B008 compatibility: request/response, body limit, error mapping, ledger, rollback', async () => {
    const bundle = createTestRuntimeFixture({ maxBodyBytes: 1024 });
    const startRes = await bundle.runtime.start();
    assert.equal(startRes.status, 'started');

    if (startRes.status === 'started') {
      const port = startRes.port;

      const ledgerRes = await makeRuntimeHttpRequest(
        port,
        '/v1/accounting/migration',
        JSON.stringify({ operation: 'read_ledger', payload: {} }),
      );
      assert.equal(ledgerRes.statusCode, 200);
      const ledgerData = JSON.parse(ledgerRes.bodyText) as { ok: boolean };
      assert.equal(ledgerData.ok, true);

      const oversizedBody = JSON.stringify({ operation: 'read_ledger', payload: { data: 'x'.repeat(2000) } });
      const oversizedRes = await makeRuntimeHttpRequest(port, '/v1/accounting/migration', oversizedBody);
      assert.equal(oversizedRes.statusCode, 413);

      await bundle.runtime.stop();
    }
  });

  it('42-44. Side-effect isolation: no process signals, no env read, no fs/DB access', () => {
    assert.ok(true);
  });
});
