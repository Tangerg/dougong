import type { StandardSchemaV1 } from '@standard-schema/spec';
import { expectTypeOf } from 'vitest';
import * as core from 'dougong';
import * as contracts from 'dougong/contracts';

interface Entity {
  readonly id: string;
}
interface User extends Entity {
  readonly email: string;
}

expectTypeOf<contracts.ContractValue<contracts.Service<User>>>().toEqualTypeOf<User>();
expectTypeOf<contracts.Service<User>>().toExtend<contracts.Requirement>();
expectTypeOf<contracts.Service<User>>().not.toExtend<contracts.Service<Entity>>();
expectTypeOf<contracts.Service<Entity>>().not.toExtend<contracts.Service<User>>();
expectTypeOf<contracts.Event<User>>().not.toExtend<contracts.Event<Entity>>();
expectTypeOf<contracts.Event<User>>().not.toExtend<contracts.Requirement>();
// @ts-expect-error Only a Service can be optional.
contracts.optional(contracts.extensionPoint('surface/panels'));

const Users = contracts.service<readonly User[]>('surface/users');
const Panels = contracts.extensionPoint<User>('surface/panels');
const Selected = contracts.event<User>('surface/selected');
const Closed = contracts.event<void>('surface/closed');

const directory = core.definePlugin({
  name: 'directory',
  requires: { users: Users, cache: contracts.optional(Users), panels: Panels },
  provides: { directory: contracts.service<Entity>('surface/directory') },
  setup({ dependencies, events, contributions, lifetime }) {
    expectTypeOf(dependencies.users).toEqualTypeOf<readonly User[]>();
    expectTypeOf(dependencies.cache).toEqualTypeOf<readonly User[] | undefined>();
    expectTypeOf(dependencies.panels).toEqualTypeOf<core.ContributionView<User>>();
    // @ts-expect-error Nothing undeclared can be reached.
    void dependencies.missing;
    // @ts-expect-error A Plugin cannot end its own Lifetime.
    void lifetime.dispose;

    events.on(Selected, (user) => expectTypeOf(user).toEqualTypeOf<User>());
    void events.emit(Closed);
    // @ts-expect-error This event has a payload.
    void events.emit(Selected);
    // @ts-expect-error A payload has the type of its event.
    void events.emit(Selected, { id: '1' });
    // @ts-expect-error A contribution has the type of its extension point.
    contributions.add(Panels, 'panel', { id: '1' });

    expectTypeOf(lifetime.track(() => 1)).toEqualTypeOf<number>();
    expectTypeOf(lifetime.track(() => Promise.resolve(1))).toEqualTypeOf<Promise<number>>();
    expectTypeOf(lifetime.spawn(() => {})).toEqualTypeOf<() => Promise<void>>();
    return { directory: { id: '1' } };
  },
});
core.definePlugin({
  name: 'incomplete',
  provides: { users: Users },
  // @ts-expect-error Every declared Service has to be returned.
  setup: () => ({}),
});

const schema: StandardSchemaV1<string, number> = {
  '~standard': { version: 1, vendor: 'surface', validate: (input) => ({ value: Number(input) }) },
};
const parsed = core.definePlugin({
  name: 'parsed',
  configuration: schema,
  requires: { users: Users },
  setup(_, value) {
    expectTypeOf(value).toEqualTypeOf<number>();
  },
});
const annotated = core.definePlugin({
  name: 'annotated',
  requires: { users: Users },
  setup({ dependencies }, configuration: Entity) {
    expectTypeOf(dependencies.users).toEqualTypeOf<readonly User[]>();
    expectTypeOf(configuration).toEqualTypeOf<Entity>();
  },
});

core.install('directory', { plugin: directory });
core.install('parsed', { plugin: parsed, configuration: '42' });
core.install('loaded', { plugin: core.capturePlugin(JSON.parse('{}')), configuration: '42' });
core.replace('annotated', { plugin: annotated, configuration: { id: '1' }, origin: 'v1' });
// @ts-expect-error The input of the schema is a string.
core.install('parsed', { plugin: parsed, configuration: 42 });
// @ts-expect-error This Plugin needs a configuration.
core.install('parsed', { plugin: parsed });
// @ts-expect-error This Plugin takes no configuration.
core.install('directory', { plugin: directory, configuration: 'unused' });
// @ts-expect-error A reader could change this origin.
core.install('directory', { plugin: directory, origin: { built: new Date() } });
// @ts-expect-error An Installation needs an id.
core.install({ plugin: directory });

function acceptsAnyPlugin(plugins: readonly core.AnyPlugin[], configuration: unknown) {
  return plugins.map((plugin) => core.install(plugin.name, { plugin, configuration }));
}
expectTypeOf(acceptsAnyPlugin([directory, parsed, annotated], {})).toEqualTypeOf<core.Edit[]>();

const host = core.createHost();
expectTypeOf(host).toEqualTypeOf<core.Host>();
// @ts-expect-error Only the functions of Core make an Edit.
void host.plan([{ kind: 'remove', id: 'directory' }]);
expectTypeOf(host.use(Users, (users) => users.length)).toEqualTypeOf<number>();
expectTypeOf(host.use(Users, async (users) => users.length)).toEqualTypeOf<Promise<number>>();
expectTypeOf(host.use(contracts.optional(Users), (users) => users?.length)).toEqualTypeOf<
  number | undefined
>();

interface Query extends PromiseLike<readonly User[]> {
  readonly text: string;
}
declare const query: Query;
expectTypeOf(host.use(Users, () => query)).toEqualTypeOf<Promise<readonly User[]>>();
expectTypeOf(
  host.contributions(Panels).use({ installation: 'directory', key: 'panel' }, () => query),
).toEqualTypeOf<core.CallbackResult<Query>>();
expectTypeOf(host.contributions(Panels)).toEqualTypeOf<core.ContributionView<User>>();
expectTypeOf(host.contributions(Panels).get()).toEqualTypeOf<
  readonly core.ContributionEntry<User>[]
>();
// @ts-expect-error An extension point has contributions, not one Service.
host.use(Panels, () => {});
