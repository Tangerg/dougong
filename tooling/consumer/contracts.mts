import { event, extensionPoint, optional, service, type ContractValue } from "dougong/contracts";

export const GREETING = service<{ greet(name: string): string }>("consumer/greeting");
export const ACTIONS = extensionPoint<() => string>("consumer/actions");
export const REMOTE = service<{ value: string }>("consumer/remote");
export const OPTIONAL_REMOTE = optional(REMOTE);
export const CHANGED = event<ContractValue<typeof REMOTE>>("consumer/changed");
