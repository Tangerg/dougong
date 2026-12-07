import { benchmarkScale } from "./scale-benchmark.ts";
import { benchmarkStartup } from "./startup-benchmark.ts";

const startup = await benchmarkStartup();
console.log(`${startup.plugins} plugins × ${startup.delayMilliseconds} ms setup`);
console.log(`  independent topology: ${startup.independentMilliseconds.toFixed(1)} ms`);
console.log(`  dependency chain:     ${startup.chainedMilliseconds.toFixed(1)} ms`);

const scale = await benchmarkScale();
console.log(`${scale.count} independent plugins`);
console.log(`  Host start:           ${scale.startMilliseconds.toFixed(1)} ms`);
console.log(`  Host stop:            ${scale.stopMilliseconds.toFixed(1)} ms`);
console.log(`  Platform activation:  ${scale.activationMilliseconds.toFixed(1)} ms`);
