// MySQL/MariaDB driver: value decoding and table-lock tracking without a server (the live
// behaviour is covered in __tests__/drivers.live.test.ts, gated by TEDOOO_DP_IT=1), and the id a
// cancel sends in KILL QUERY, against a scripted server speaking the protocol (mysql2's own).

import type { AddressInfo, Server as NetServer } from 'node:net'
import mysql from 'mysql2'
import { afterEach, describe, expect, it } from 'vitest'
import { DataDriverError, type DataDriver } from '../contracts'
import { makeRecord } from '../__tests__/engine-fixtures'
import { __mysqlInternals, createMysqlDriver } from './mysql'

const { decodeValue } = __mysqlInternals

const BIT = 0x10
const bitColumn = (bits: number) => ({
  name: 'b',
  columnType: BIT,
  characterSet: 63,
  flags: 32,
  columnLength: bits,
  decimals: 0
})

describe('mysql value decoding', () => {
  it('decodes BIT up to 53 bits as a number (unquoted on write-back), wider as exact text', () => {
    expect(decodeValue(Buffer.from([0x01]), bitColumn(1), 64)).toBe(1)
    expect(decodeValue(Buffer.from([0x05]), bitColumn(8), 64)).toBe(5)
    expect(
      decodeValue(Buffer.from([0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), bitColumn(53), 64)
    ).toBe(2 ** 53 - 1)
    expect(decodeValue(Buffer.alloc(8, 0xff), bitColumn(64), 64)).toBe('18446744073709551615')
    expect(decodeValue(Buffer.from([0x00, 0x05]), bitColumn(64), 64)).toBe('5')
    expect(decodeValue(null, bitColumn(8), 64)).toBeNull()
  })
})

describe('mysql table-lock tracking', () => {
  const { tableLockEffect } = __mysqlInternals

  it('notices the statements that take table locks (a START TRANSACTION would release them)', () => {
    for (const sql of [
      'LOCK TABLES accounts WRITE',
      'lock table accounts read, orders write',
      '/* note */ -- why\n# more\n  LOCK TABLES t WRITE',
      'FLUSH TABLES t1, t2 WITH READ LOCK',
      'FLUSH TABLES WITH READ LOCK',
      'FLUSH TABLES t FOR EXPORT'
    ])
      expect(tableLockEffect(sql), sql).toBe('takes')
  })

  it('notices the statements that release them', () => {
    for (const sql of [
      'UNLOCK TABLES',
      'unlock table',
      'START TRANSACTION',
      'start transaction read only',
      'BEGIN',
      'begin work;',
      '-- go\nBEGIN'
    ])
      expect(tableLockEffect(sql), sql).toBe('releases')
  })

  it('leaves everything else alone', () => {
    for (const sql of [
      'SELECT * FROM t FOR UPDATE',
      'SELECT * FROM t LOCK IN SHARE MODE',
      'BEGIN NOT ATOMIC SELECT 1; END',
      'FLUSH TABLES',
      'COMMIT',
      'ROLLBACK',
      "SELECT 'LOCK TABLES t WRITE'",
      '/*!40000 ALTER TABLE t DISABLE KEYS */'
    ])
      expect(tableLockEffect(sql), sql).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------
// Cancel: which id KILL QUERY names
// ---------------------------------------------------------------------------------------------

type FakeKind =
  /** No proxy: the handshake's thread id is CONNECTION_ID(). */
  | 'direct'
  /** Answers KILL and the bare SELECT CONNECTION_ID() itself, with its own session ids. */
  | 'proxysql'
  /** Hands out its own ids in the handshake and forwards everything else to the backend. */
  | 'forwarding-proxy'

interface FakeServer {
  port: number
  /** Ids named by the KILL QUERY statements received, in order. */
  kills: number[]
  /** Every statement received. */
  statements: string[]
  close(): Promise<void>
}

/** What the server-side half of a mysql2 connection offers (untyped in mysql2). */
interface ServerSide {
  serverHandshake(args: Record<string, unknown>): void
  writeOk(): void
  writeError(args: { code: number; message: string }): void
  writeTextResult(rows: Array<Record<string, string>>, columns: unknown[]): void
  on(event: string, listener: (...args: never[]) => void): void
  stream: { destroy(): void }
  /** Packet numbering starts over with each command; mysql2's server leaves that to its user. */
  _resetSequenceId(): void
}

const textColumn = (name: string): Record<string, unknown> => ({
  catalog: 'def',
  schema: '',
  table: '',
  orgTable: '',
  name,
  orgName: name,
  characterSet: 33,
  columnLength: 255,
  columnType: 0xfd,
  flags: 0,
  decimals: 0
})

/**
 * A server that holds every SELECT SLEEP until a KILL QUERY names the id it goes by: its
 * client-session id (ProxySQL) or the backend thread id (direct, or a proxy forwarding KILL).
 * Like ProxySQL, it answers a KILL of an id it does not know with OK.
 */
async function startFakeServer(kind: FakeKind): Promise<FakeServer> {
  const kills: number[] = []
  const statements: string[] = []
  const sleeping = new Map<number, ServerSide>()
  const open = new Set<ServerSide>()
  let nextSessionId = 7001
  const server = mysql.createServer((raw: unknown) => {
    const conn = raw as ServerSide
    const sessionId = nextSessionId++
    const backendId = kind === 'direct' ? sessionId : sessionId - 7000 + 30
    const killId = kind === 'proxysql' ? sessionId : backendId
    open.add(conn)
    conn.on('error', () => undefined)
    conn.on('quit', () => conn.stream.destroy())
    // mysql2's server hands SET … statements to this event.
    conn.on('stmt_prepare', () => {
      conn.writeOk()
      conn._resetSequenceId()
    })
    conn.on('query', ((sql: string) => {
      statements.push(sql)
      const one = (row: Record<string, string>): void =>
        conn.writeTextResult([row], Object.keys(row).map(textColumn))
      const kill = /^KILL QUERY (\d+)$/.exec(sql)
      if (kill) {
        const id = Number(kill[1])
        kills.push(id)
        const victim = sleeping.get(id)
        sleeping.delete(id)
        victim?.writeError({ code: 1317, message: 'Query execution was interrupted' })
        victim?._resetSequenceId()
        conn.writeOk()
      } else if (/^SELECT SLEEP\(/i.test(sql)) {
        sleeping.set(killId, conn)
        return
      } else if (sql === 'SELECT CONNECTION_ID()') {
        one({ 'CONNECTION_ID()': String(kind === 'proxysql' ? sessionId : backendId) })
      } else if (/CONNECTION_ID\(\) AS id/.test(sql)) {
        one({ v: '8.0.36', db: 'shop', ro: '0', id: String(backendId) })
      } else if (/sql_mode/.test(sql)) {
        one({ mode: '' })
      } else {
        conn.writeOk()
      }
      conn._resetSequenceId()
    }) as (...args: never[]) => void)
    conn.serverHandshake({
      protocolVersion: 10,
      serverVersion: '8.0.36',
      connectionId: sessionId,
      statusFlags: 2,
      characterSet: 33,
      capabilityFlags: 0xffffff,
      authCallback: (_client: unknown, accept: (error: null) => void) => {
        accept(null)
        conn._resetSequenceId()
      }
    })
  })
  // mysql2's Server wraps a net.Server and passes only a port on to it.
  const net = (server as unknown as { _server: NetServer })._server
  await new Promise<void>((resolve) => net.listen(0, '127.0.0.1', resolve))
  return {
    port: (net.address() as AddressInfo).port,
    kills,
    statements,
    close: async () => {
      for (const conn of open) conn.stream.destroy()
      net.close()
    }
  }
}

describe('mysql cancel', () => {
  let server: FakeServer | null = null
  let driver: DataDriver | null = null

  afterEach(async () => {
    await driver?.close()
    await server?.close()
    driver = null
    server = null
  })

  const connect = async (kind: FakeKind): Promise<{ server: FakeServer; driver: DataDriver }> => {
    server = await startFakeServer(kind)
    driver = createMysqlDriver({
      project: makeRecord({
        engine: 'mysql',
        config: { host: '127.0.0.1', port: server.port, user: 'app', database: 'shop' }
      }),
      secrets: { password: 'pw' },
      redact: (text) => text
    })
    await driver.connect()
    return { server, driver }
  }

  /** Starts a long statement, cancels it, and answers how the statement ended. */
  const cancelSleep = async (d: DataDriver): Promise<unknown> => {
    const run = d
      .execute('SELECT SLEEP(600)', { limit: null, hardCap: 1000, readOnlySandbox: false })
      .then(
        () => 'finished',
        (error: unknown) => error
      )
    await new Promise((resolve) => setTimeout(resolve, 50))
    await d.cancelCurrent()
    return Promise.race([
      run,
      new Promise((resolve) => setTimeout(() => resolve('still running'), 1_500))
    ])
  }

  it('through ProxySQL, kills the session by the id ProxySQL knows it by', async () => {
    const { server: s, driver: d } = await connect('proxysql')
    const outcome = await cancelSleep(d)
    // 7001: the session's handshake id. 31, its backend's CONNECTION_ID(), means nothing to
    // ProxySQL (or names another client's session): it would answer OK and stop nothing.
    expect(s.kills).toEqual([7001])
    expect(outcome).toBeInstanceOf(DataDriverError)
    expect((outcome as DataDriverError).cancelled).toBe(true)
  })

  it('connected directly, kills the session thread without an extra round trip', async () => {
    const { server: s, driver: d } = await connect('direct')
    const outcome = await cancelSleep(d)
    expect(s.kills).toEqual([7001])
    expect((outcome as DataDriverError).cancelled).toBe(true)
    expect(s.statements).not.toContain('SELECT CONNECTION_ID()')
  })

  it('through a proxy that forwards KILL, kills the backend thread', async () => {
    const { server: s, driver: d } = await connect('forwarding-proxy')
    const outcome = await cancelSleep(d)
    expect(s.kills).toEqual([31])
    expect((outcome as DataDriverError).cancelled).toBe(true)
  })
})
