import { LOCAL_USER_ID } from '@lcc/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LOCAL_USER_DISPLAY_NAME, seedLocalUser } from '../../src/index.js';
import { countRows, insertUser, resetData, startMigratedDatabase } from './support.js';
import type { TestDatabase } from './support.js';

// AC4: seed는 local 사용자 한 행만 만들고 재실행해도 한 행이다

let database: TestDatabase;

beforeAll(async () => {
  database = await startMigratedDatabase();
});

afterAll(async () => {
  await database.stop();
});

beforeEach(async () => {
  await resetData(database.client.pool);
});

describe('seedLocalUser', () => {
  it('처음에는 사용자를 만들고 true를 돌려준다', async () => {
    const created = await seedLocalUser(database.client.db);

    expect(created).toBe(true);
    const result = await database.client.pool.query<{ id: string; display_name: string }>('SELECT id, display_name FROM users');
    expect(result.rows).toEqual([{ id: LOCAL_USER_ID, display_name: 'local' }]);
    expect(LOCAL_USER_DISPLAY_NAME).toBe('local');
  });

  it('두 번 실행해도 users에는 정확히 한 행이다 (두 번째는 false)', async () => {
    const first = await seedLocalUser(database.client.db);
    const second = await seedLocalUser(database.client.db);

    expect([first, second]).toEqual([true, false]);
    expect(await countRows(database.client.pool, 'users')).toBe(1);
  });

  it('여러 번 연속 실행해도 한 행이고 created_at이 바뀌지 않는다', async () => {
    await seedLocalUser(database.client.db);
    const before = await database.client.pool.query<{ created_at: Date }>('SELECT created_at FROM users');

    for (let i = 0; i < 5; i += 1) {
      await seedLocalUser(database.client.db);
    }

    const after = await database.client.pool.query<{ created_at: Date }>('SELECT created_at FROM users');
    expect(await countRows(database.client.pool, 'users')).toBe(1);
    expect(after.rows[0]?.created_at.getTime()).toBe(before.rows[0]?.created_at.getTime());
  });

  it('동시에 여러 번 실행해도 한 행만 생긴다', async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => seedLocalUser(database.client.db)));

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await countRows(database.client.pool, 'users')).toBe(1);
  });

  it('이미 다른 이름으로 존재하는 local 사용자는 덮어쓰지 않는다', async () => {
    await database.client.pool.query('INSERT INTO users (id, display_name) VALUES ($1, $2)', [LOCAL_USER_ID, 'renamed']);

    const created = await seedLocalUser(database.client.db);

    expect(created).toBe(false);
    const result = await database.client.pool.query<{ display_name: string }>('SELECT display_name FROM users WHERE id = $1', [LOCAL_USER_ID]);
    expect(result.rows[0]?.display_name).toBe('renamed');
  });

  it('다른 사용자 행에 영향을 주지 않는다', async () => {
    await insertUser(database.client.pool, 'someone-else');

    await seedLocalUser(database.client.db);

    expect(await countRows(database.client.pool, 'users')).toBe(2);
  });
});
