import { expectTypeOf } from 'vitest';
import { batch, bridge, computed, signal, type Readable } from '@dougongjs/reactive';

interface Entity {
  readonly id: string;
}

interface User extends Entity {
  readonly email: string;
}

const [user, setUser, latestUser] = signal<User>({ id: 'one', email: 'one@example.test' });
expectTypeOf(user).toEqualTypeOf<Readable<User>>();
expectTypeOf(setUser).toEqualTypeOf<(value: User) => void>();
expectTypeOf(latestUser).toEqualTypeOf<() => User>();
expectTypeOf(user).toExtend<Readable<Entity>>();
expectTypeOf<Readable<Entity>>().not.toExtend<Readable<User>>();
// A writer accepts exactly its signal's values, so a pair cannot be widened.
expectTypeOf<ReturnType<typeof signal<User>>>().not.toExtend<ReturnType<typeof signal<Entity>>>();

// @ts-expect-error Only the writer can change a signal.
user.get = () => ({ id: 'two', email: '' });

expectTypeOf(user.subscribe(() => {})).toEqualTypeOf<() => void>();
expectTypeOf(computed(() => user.get().email)).toEqualTypeOf<Readable<string>>();
expectTypeOf(
  computed(
    () => [user.get().id],
    (previous, next) => previous.length === next.length,
  ),
).toEqualTypeOf<Readable<string[]>>();
expectTypeOf(batch(() => 7 as const)).toEqualTypeOf<7>();
expectTypeOf(bridge(user)).toEqualTypeOf<readonly [value: Readable<User>, close: () => void]>();

// Any object with the two methods is a source.
expectTypeOf(
  bridge({ get: () => 1, subscribe: (listener: () => void) => (listener(), () => {}) }),
).toEqualTypeOf<readonly [value: Readable<number>, close: () => void]>();
