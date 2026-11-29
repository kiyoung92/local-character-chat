import { LOCAL_USER_ID } from '@lcc/shared';

import type { Database } from './client.js';
import { users } from './schema/index.js';

export const LOCAL_USER_DISPLAY_NAME = 'local';

// 고정 local 사용자를 멱등하게 시드한다. 새로 만들었으면 true를 반환한다.
export async function seedLocalUser(db: Database): Promise<boolean> {
  const inserted = await db
    .insert(users)
    .values({ id: LOCAL_USER_ID, displayName: LOCAL_USER_DISPLAY_NAME })
    .onConflictDoNothing({ target: users.id })
    .returning({ id: users.id });
  return inserted.length > 0;
}
