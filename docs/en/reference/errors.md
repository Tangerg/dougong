# Error codes

```ts
try {
  await host.apply(plan);
} catch (error) {
  if (!(error instanceof DougongError) || error.code !== "HOST_BUSY") throw error;
  showMessage("Please try again");
}
```

A cancellation rejects with `signal.reason` and has no code. Errors thrown by plugins and callbacks are never replaced. They only become the `cause` when a command fails.

Using the API in a wrong way throws a `TypeError`, and a configuration that cannot be copied throws a `DataCloneError`. They have no code either.

## Planning

| Code | When |
| --- | --- |
| `PLUGIN_INVALID` | The declaration has no name or `setup`, or one of its Contracts or its schema is not valid |
| `INSTALLATION_CONFLICT` | The id to install already exists |
| `INSTALLATION_MISSING` | The id of the edit is not installed |
| `SERVICE_MISSING` | No plugin provides a required Service |
| `SERVICE_CONFLICT` | Two plugins provide the same Service |
| `SERVICE_CYCLE` | Plugins depend on each other. `details.installations` is the path of the dependencies |
| `CONFIGURATION_INVALID` | The schema rejected the configuration. `details.issues` lists every problem |

## Execution

| Code | When |
| --- | --- |
| `PLAN_STALE` | There has been a commit since the plan was made, or it comes from another Host. Make a new plan |
| `HOST_BUSY` | Another command is running, or a plugin that has to stop is borrowed |
| `PROVIDES_INVALID` | `setup` did not return a Service that the plugin declares |
| `TRANSITION_FAILED` | A plugin failed to start and the Host is [back in its previous state](../guide/transactions.md#execution) |
| `HOST_QUARANTINED` | Something could not be released, or the previous state could not be restored. The Host [accepts no more commands](../guide/transactions.md#quarantine) |

## Use

| Code | When |
| --- | --- |
| `SERVICE_UNAVAILABLE` | The Service borrowed with `host.use` has no running provider at the moment |
| `CONTRIBUTION_UNAVAILABLE` | The entry passed to `use` has been removed, or its plugin is not running |
| `INSTANCE_NOT_RUNNING` | A plugin emitted an event before its start had succeeded or after it had stopped |
| `LIFETIME_DISPOSED` | A resource, work, a listener or a contribution was added to a Lifetime that has ended |

## Platform

| Code | When |
| --- | --- |
| `MANIFEST_INVALID` | Fields of the manifest are not valid. The message lists every problem |
| `API_INCOMPATIBLE` | The plugin does not work with the API version of the application |
| `ARTIFACT_NOT_SELECTED` | No build is selected for a plugin that should be installed |
| `DEPENDENCY_UNSATISFIED` | After the delivery a plugin would miss a dependency or find an unsuitable version |
| `ARTIFACT_UNAVAILABLE` | An authorization or a load failed. `details.failures` has the reason for every plugin |
| `PERMISSION_DENIED` | `allowPermissions` does not grant a permission that the plugin needs |
