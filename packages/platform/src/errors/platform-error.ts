import { DougongError } from "dougong";
import type * as platformErrorCodes from "./error-codes.js";

export const admissionPhase = "admission";
export const artifactPlanningPhase = "artifactPlanning";

export type PlatformErrorCode = (typeof platformErrorCodes)[keyof typeof platformErrorCodes];

export class PlatformError extends DougongError<PlatformErrorCode> {
  override readonly name: string = "PlatformError";
}
