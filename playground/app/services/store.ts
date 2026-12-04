import { useRecommendedStore } from '@warp-drive/core';
import { withDefaults } from '@warp-drive/core/reactive';
import { JSONAPICache } from '@warp-drive/json-api';
import { MockHandler } from 'playground/lib/mock-api';

const field = (name: string) => ({ kind: 'field' as const, name });

const Store = useRecommendedStore({
  cache: JSONAPICache,
  handlers: [MockHandler],
  schemas: [
    withDefaults({ type: 'user', fields: ['name', 'email', 'role'].map(field) }),
    withDefaults({ type: 'todo', fields: ['title', 'done', 'owner'].map(field) }),
    withDefaults({ type: 'post', fields: ['title', 'body', 'author'].map(field) }),
    withDefaults({ type: 'profile', fields: ['name', 'age', 'church', 'kind', 'guardian', 'bio'].map(field) }),
    withDefaults({ type: 'invite', fields: ['email', 'role', 'invited_by', 'accepted_at'].map(field) }),
    withDefaults({ type: 'suggestion', fields: ['child', 'candidate', 'guardian'].map(field) }),
    withDefaults({ type: 'question', fields: ['profile', 'prompt', 'answer'].map(field) }),
  ],
});

type Store = InstanceType<typeof Store>;

export default Store;
