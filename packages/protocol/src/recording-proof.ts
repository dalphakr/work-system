import { z } from "zod";

// The run-bound device transport attests the original recording after local folding.
const originalRecordingProof = z
  .string()
  .regex(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
const issueRecordingProof = z
  .string()
  .regex(/^issue1\.[0-9a-fA-F-]{36}\.[0-9a-fA-F-]{36}\.[A-Za-z0-9_-]{43}$/);
export const initialRecordingProof = z.union([
  originalRecordingProof,
  issueRecordingProof,
]);
export const movedRecordingProof = z
  .string()
  .regex(
    /^move1\.[0-9a-fA-F-]{36}\.[0-9a-fA-F-]{36}\.(?:original|[0-9a-fA-F-]{36})\.[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/,
  );
export const recordingProof = z.union([
  initialRecordingProof,
  movedRecordingProof,
]);
