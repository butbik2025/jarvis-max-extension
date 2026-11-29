import { createWriteStream, existsSync, unlinkSync } from "node:fs";
import { Transform } from "node:stream";
import { pipeline, finished } from "node:stream/promises";

function tooLargeError() {
  const error = new Error("FILE_TOO_LARGE");
  error.code = "FILE_TOO_LARGE";
  return error;
}

export async function writeBoundedStream(
  readable,
  target,
  { maxBytes, budget = null } = {},
) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error("maxBytes must be a positive integer");
  }
  if (budget && (!Number.isSafeInteger(budget.maxBytes) || budget.maxBytes < 1)) {
    throw new Error("shared budget is invalid");
  }
  const declared = Number(readable?.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLargeError();

  let bytes = 0;
  const guard = new Transform({
    transform(chunk, _encoding, callback) {
      const size = chunk.length;
      if (bytes + size > maxBytes) return callback(tooLargeError());
      if (budget && budget.used + size > budget.maxBytes) return callback(tooLargeError());
      bytes += size;
      if (budget) budget.used += size;
      callback(null, chunk);
    },
  });
  const output = createWriteStream(target, { flags: "wx", mode: 0o600 });
  let created = false;
  output.once("open", () => { created = true; });
  try {
    await pipeline(readable, guard, output);
    return { bytes };
  } catch (error) {
    // Node 20 can reject pipeline before the async file open has completed.
    // Wait for close before cleanup, or a late open recreates an empty file.
    output.destroy();
    await finished(output, { cleanup: true }).catch(() => {});
    if (budget) budget.used = Math.max(0, budget.used - bytes);
    if (created && existsSync(target)) {
      try { unlinkSync(target); } catch {}
    }
    throw error;
  }
}
