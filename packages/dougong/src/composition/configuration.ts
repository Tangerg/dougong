import type { CancellationSignal } from '../primitives/cancellation.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { waitForResult } from '../primitives/wait-for-result.js';
import { captureConfiguration, type ConfigurationValue } from '../primitives/data-capture.js';
import { ConfigurationValidationError } from '../errors/dougong-error.js';

// Validation is application code: a newer revision detaches this Plan from a validator that never settles.
export async function validatePluginConfiguration(
  schema: StandardSchemaV1.Props<unknown, unknown>,
  input: ConfigurationValue | undefined,
  installationId: string,
  validity: CancellationSignal,
): Promise<ConfigurationValue | undefined> {
  const result = await waitForResult(validity, () => schema.validate(input));
  validity.throwIfAborted();
  if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
    const { issues } = result;
    if (issues !== undefined) {
      throw new ConfigurationValidationError(issues, {
        details: { installation: installationId, phase: 'configuration', outcome: 'rejected' },
      });
    }
    if ('value' in result) return captureConfiguration(result.value);
  }
  throw new TypeError(
    `Configuration validator for '${installationId}' must return a value or an issues array`,
  );
}
